# Third-party notices

This repository is proprietary to GOGO HOLDING Thailand Limited Partnership
(see [LICENSE](LICENSE)). The parts listed below come from third parties and
stay under their own licences. Their copyright and licence notices must be
kept with them. The root `LICENSE` does not apply to them and does not limit
the rights their licences grant.

Packages installed from npm (and other package registries) are not part of
this repository. Each keeps the licence published with that package.

| Part | Where | Upstream | Licence | Notice kept in |
| --- | --- | --- | --- | --- |
| TailAdmin dashboard template (the starting point of the admin app) | `apps/admin/` | TailAdmin, Copyright (c) 2023 TailAdmin | MIT | [`apps/admin/LICENSE`](apps/admin/LICENSE) |
| Loopo design tokens (the admin's Loopo look, added by PR #9244) | `apps/admin/src/app/globals.css` (`loopo-theme` block) | Ingot UI's Loopo kit, github.com/jubayer910/Loopo, Copyright (c) 2026 Ingot UI | MIT | The CSS comment in that block, and the MIT text below |
| Phosphor icon drawings (the admin frame's icon paths) | `apps/admin/src/redesign/frame/frameIcons.tsx` | Copied from phosphor-react-native (drawings by Phosphor Icons), Copyright (c) 2020 Dustin Do | MIT | The comment at the top of that file, and the MIT text below |
| Thai postal code data | `apps/app/src/data/thaiPostalCodes.json` | github.com/thailand-geography-data/thailand-geography-json, Copyright (c) 2023-Present Joe Takara | MIT | [`apps/app/src/data/thaiPostalCodes.LICENSE.txt`](apps/app/src/data/thaiPostalCodes.LICENSE.txt) |
| Anuphan font (share card images) | `apps/api/assets/fonts/` | Copyright 2019 The Anuphan Project Authors (github.com/cadsondemak/Anuphan) | SIL Open Font License 1.1 | [`apps/api/assets/fonts/OFL.txt`](apps/api/assets/fonts/OFL.txt) |
| Swarm agent skill | `.claude/skills/gogocash-swarm/` | Adapted from cursor/plugins, Copyright (c) 2026 Lauren Tan | MIT | [`.claude/skills/gogocash-swarm/LICENSE`](.claude/skills/gogocash-swarm/LICENSE) |
| Design review agent skill | `.claude/skills/gogocash-design-review/` | Adapted from google/elephant-goldfish-model v0.2.0 | Apache License 2.0 | [`.claude/skills/gogocash-design-review/LICENSE`](.claude/skills/gogocash-design-review/LICENSE) |

The `LICENSE` file inside `apps/admin/` is TailAdmin's MIT licence. It covers
the TailAdmin template code the admin app started from, not the rest of the
admin app, which is the Company's own proprietary code under the root
`LICENSE`.

## MIT licence text for the Loopo design tokens and Phosphor icon drawings

The same MIT terms apply to both, each under its own copyright line.

```text
MIT License

Copyright (c) 2026 Ingot UI (Loopo design tokens)
Copyright (c) 2020 Dustin Do (phosphor-react-native icon drawings)

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

When you bring in third-party code, data, fonts or assets, add a row here and
keep its licence file next to it.
