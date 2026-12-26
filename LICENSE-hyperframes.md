# HyperFrames skills

`third_party/hyperframes-skills/` contains part of the agent skills of
[heygen-com/hyperframes](https://github.com/heygen-com/hyperframes), version 0.10.63, commit
`78f4432694ed91817a9be6b62e2c02fb46026855`.

Copyright 2026 HeyGen, Inc. Licensed under the Apache License, Version 2.0. The full licence is in
[`third_party/hyperframes-skills/LICENSE`](third_party/hyperframes-skills/LICENSE) and also travels
inside the packaged application, in `library.json`. The upstream repository had no `NOTICE` file at that
commit.

## Changes

- The files under `files/` are byte-identical to the originals. Only their names change: the leading dot
  of a folder is removed and `.txt` is added, so that no agent loads them as its own skills.
- `library.json`, the text that Aivora gives to its agents, leaves out some lines: commands, accounts,
  telemetry and promotion. Nothing is added or rewritten. `manifest.json` lists every removed line with
  its reason.
- Scripts, images, audio, fonts and the files listed as excluded in `manifest.json` are not included.

HeyGen does not sponsor or endorse Aivora.
