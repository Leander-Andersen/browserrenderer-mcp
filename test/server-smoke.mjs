// Run with node test/server-smoke.mjs after installing Playwright's Chromium.
// Start both production entry points in a temporary layout, without systemd,
// external sites, credentials or changes to an installed service.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { access, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { chromium } from 'playwright-core';
import pkg from '../package.json' with { type: 'json' };

const root = resolve(import.meta.dirname, '..');
const exe = process.env.BRMCP_TEST_CHROMIUM || chromium.executablePath();
await access(exe);
const host = '127.0.0.1';
const dir = await mkdtemp(join(tmpdir(), 'brmcp-smoke-'));
const children = [];

async function reserve() {
  const server = net.createServer().listen(0, host);
  await once(server, 'listening');
  return server;
}

async function start(command, args, env, port) {
  const child = spawn(command, args, { cwd: dir, env, stdio: 'inherit' });
  children.push(child);
  await once(child, 'spawn');
  for (let attempt = 0; attempt < 150; attempt++) {
    assert.equal(child.exitCode ?? child.signalCode, null, command + ' exited during startup');
    try {
      const res = await fetch(`http://${host}:${port}/mcp`, { method: 'HEAD', signal: AbortSignal.timeout(1000) });
      if (res.status) return;
    } catch (err) {
      if (err.cause?.code !== 'ECONNREFUSED') throw err;
    }
    await delay(100);
  }
  throw new Error(command + ' did not start');
}

try {
  await symlink(join(root, 'packaging/bin'), join(dir, 'bin'));
  await symlink(join(root, 'node_modules'), join(dir, 'node_modules'));
  await writeFile(join(dir, 'identity.json'), '{}');

  const gateway = await reserve();
  const port = gateway.address().port;
  const upstream = await reserve().finally(() => gateway.close());
  const upstreamPort = upstream.address().port;
  upstream.close();
  const env = {
    PATH: process.env.PATH, HOME: dir, BRMCP_APP_DIR: dir,
    BRMCP_DATA_DIR: join(dir, 'upstream'), BRMCP_GATEWAY_DATA_DIR: join(dir, 'gateway'),
    BRMCP_HOSTNAME: `${host}:${port}`, BRMCP_PORT: String(port), BRMCP_UPSTREAM_PORT: String(upstreamPort),
    BRMCP_EXECUTABLE_PATH: exe, BRMCP_IDENTITY_FILE: join(dir, 'identity.json'),
    BRMCP_NO_SANDBOX: '1', BRMCP_UI_AUTH: 'off',
  };
  await start(join(dir, 'bin/start.sh'), [], env, upstreamPort);
  await start(process.execPath, [join(root, 'gateway/server.mjs')], env, port);

  const endpoint = new URL(`http://${env.BRMCP_HOSTNAME}/mcp`);
  const client = new Client({ name: 'server-smoke', version: '1.0.0' });
  const transport = new StreamableHTTPClientTransport(endpoint);
  try {
    await client.connect(transport);
    const info = await client.callTool({ name: 'server_info', arguments: {} });
    assert.ok(!info.isError, JSON.stringify(info.content));
    assert.equal(client.getServerVersion().version, pkg.version);
    assert.equal(JSON.parse(info.content[0].text).version, pkg.version);
    const { tools } = await client.listTools();
    for (const name of ['server_info', 'browser_navigate', 'browser_page_text', 'product_lookup']) {
      assert.ok(tools.some(t => t.name === name), 'Missing tool ' + name);
    }
    const nav = await client.callTool({ name: 'browser_navigate', arguments: { url: endpoint.origin + '/' } });
    assert.ok(!nav.isError, JSON.stringify(nav.content));
    const page = await client.callTool({ name: 'browser_page_text', arguments: { selector: 'h1' } });
    assert.ok(!page.isError, JSON.stringify(page.content));
    assert.match(page.content[0].text, /Look up/i);

    assert.ok(tools.some(t => t.name === 'browser_session_info'));
    const diagnostics = async c => {
      const reply = await c.callTool({ name: 'browser_session_info', arguments: {} });
      assert.ok(!reply.isError);
      assert.deepEqual(JSON.parse(reply.content[0].text), reply.structuredContent);
      return reply.structuredContent;
    };
    const used = await diagnostics(client);
    assert.equal(used.context, 'used');
    assert.equal(used.generation, 0);
    assert.deepEqual(nav._meta['browserrenderer/session'], used);
    assert.deepEqual(page._meta['browserrenderer/session'], used);
    assert.ok(!JSON.stringify(used).includes(transport.sessionId));

    const other = new Client({ name: 'server-smoke-second', version: '1.0.0' });
    const second = new StreamableHTTPClientTransport(endpoint);
    try {
      await other.connect(second);
      await other.listTools();
      const fresh = await diagnostics(other);
      assert.equal(fresh.context, 'fresh');
      assert.notEqual(fresh.sessionLabel, used.sessionLabel);
      const blank = await other.callTool({ name: 'browser_evaluate', arguments: { function: '() => location.href' } });
      assert.ok(!blank.isError);
      assert.match(blank.content[0].text, /about:blank/);
      assert.deepEqual(await diagnostics(client), used);
      await second.terminateSession();
    } finally {
      await other.close();
    }

    const closed = await client.callTool({ name: 'browser_more', arguments: { tool: 'browser_close', args: {} } });
    assert.ok(!closed.isError, JSON.stringify(closed.content));
    assert.deepEqual(await diagnostics(client), { ...used, context: 'reset', generation: 1, lastReset: 'browser_close' });

    const id = transport.sessionId;
    assert.ok(id);
    await transport.terminateSession();
    const stale = await fetch(endpoint, { method: 'DELETE', headers: { 'mcp-session-id': id } });
    assert.equal(stale.status, 404);
    assert.match((await stale.json()).error.message, /expired.*Initialize a new MCP session/);
    console.log('Gateway, upstream, browser navigation, page text and session cleanup passed.');
  } finally {
    await client.close();
  }
} finally {
  for (const child of children.reverse()) {
    if (child.pid && child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit');
      child.kill();
      const timer = setTimeout(() => child.kill('SIGKILL'), 5000);
      await exited;
      clearTimeout(timer);
    }
  }
  await rm(dir, { recursive: true, force: true });
}
