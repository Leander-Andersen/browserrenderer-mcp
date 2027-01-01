# Browserrenderer roadmap

[Release builds](https://github.com/Leander-Andersen/browserrenderer-mcp/releases) · [Test runs](https://github.com/Leander-Andersen/browserrenderer-mcp/actions) · [Upgrade guide](INSTALL.md)

```mermaid
flowchart TD
    A["0.10.0 · Lookup and grocery search"] --> B["Now · Harden the 0.10 series"]
    B --> C["Next feature · Find item"]
    B --> D["Release review · Test on real devices"]
    D --> E["Stable · Promote a verified build to main"]
    classDef done fill:#e1f4e6,stroke:#24834c,color:#153d25
    classDef active fill:#e1efff,stroke:#1768b4,color:#103c69,stroke-width:3px
    classDef planned fill:#fff3d8,stroke:#b47710,color:#643f04
    class A done
    class B active
    class C,D,E planned
```

## Now — 0.10.1 prereleases

| Area | What changes | Status |
| --- | --- | --- |
| Product lookup | Switch from a wrong grocery match to Electronics without retyping the code. Auto restores detection. | [Merged into dev](https://github.com/Leander-Andersen/browserrenderer-mcp/pull/25) |
| Server tests | Start both services, drive Chromium through MCP and check session cleanup. | [Merged into dev](https://github.com/Leander-Andersen/browserrenderer-mcp/pull/24) |
| Installation | Upgrade from 0.10.0 without an apt repository. Keep settings and data on removal. | [Merged into dev](https://github.com/Leander-Andersen/browserrenderer-mcp/pull/26) |
| Releases | Test Debian upgrades and publish prereleases from dev. Reserve main for stable builds. | [Merged into dev](https://github.com/Leander-Andersen/browserrenderer-mcp/pull/27) |
| Browser tests | Keep scanner timing predictable and finish background shop checks before measuring Back navigation. | [Merged into dev](https://github.com/Leander-Andersen/browserrenderer-mcp/pull/28) |

## Next feature — Find item

**Store example.** Look up the exact headphones you need, tap **Find item**,
then scan boxes on the shelf. Each scan answers one question — is this the
selected item? The target stays on screen until you leave the mode.

```mermaid
flowchart TD
    A["Look up a product"] --> B["Tap Find item"]
    B --> C["Scan with camera or external scanner<br/>or enter an EAN or varekode"]
    C --> D{"Same item?"}
    D -->|Yes| E["Match · Green flash + yes beep"]
    D -->|No| F["Mismatch · Red flash + no beep"]
    E --> C
    F --> C
    C -->|Exit| G["Return to the selected product"]
    style E fill:#dcfce7,stroke:#15803d,color:#14532d
    style F fill:#fee2e2,stroke:#b91c1c,color:#7f1d1d
```

- [ ] Keep the selected product visible. Compare locally without running another search.
- [ ] Support the phone camera, an external barcode scanner and typed codes.
- [ ] Give a distinct beep and a brief colour flash for each result. Show **Match** or **Mismatch** so the result also works without sound or colour.
- [ ] Suppress repeated camera frames of the same label while allowing deliberate rescans.
- [ ] Check consecutive matches, mismatches and switching input methods in a store.

**Matching rules to decide.** Which alternate barcodes count as the same
item? How should shop-specific article numbers be handled? The proposed
starting point is an exact match against confirmed product codes, with
article numbers limited to the originating shop.

## Before the next stable release

- [ ] Reproduce outstanding 0.10.0 bugs and add a regression test for each fix.
- [ ] Verify a misclassified item on a phone, including changing category, Back and scanning again.
- [ ] Test an upgrade on a backed-up instance and verify both services, settings and saved lookups.
- [ ] Review the candidate and its test results before merging into main.

Find item can proceed independently of the stable release review.
