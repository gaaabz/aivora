# Provider logos: sources

Every file is the unmodified asset from the brand's official kit, except `gemini-color.svg` (pending, see below). Download date of all official files: 2026-12-02. The brand marks belong to their respective owners.

## claude-spark-clay.svg

- Source: https://www.anthropic.com/press-kit (redirects to https://assets.claude.com/ae59ca4ca194dac9c9dc3bc78c5829468cb0e8af.zip)
- Kit file: `Anthropic media resources/Anthropic logos/Claude logos/3 Claude Spark/SVG/Claude Spark - Clay.svg`
- Downloaded: 2026-12-02
- Terms: https://www.anthropic.com/news (newsroom, "Download press kit"). The kit ships no usage-guideline document.
- Constraints: use as provided, Clay color `#D97757`, no recolor.
- sha256: `6d53db4be375e899c937c26cf16684a80d6e869b1928d72b37748bef2560e219`

## openai-blossom-white.svg

- Source: https://openai.com/brand/ (kit: https://cdn.openai.com/brand/openai-logos.zip)
- Kit file: `OpenAI-logos/SVGs/OAI_OpenAI-Blossom_White.svg`
- Downloaded: 2026-12-02
- Terms: https://openai.com/brand/
- Constraints: "Use the logo exactly as provided"; "Use the prescribed spacing to let the Blossom breathe"; do not "add any colors to the Blossom"; do not "modify it in any way".
- sha256: `01d158767c4eec0e47bd617e67759c33da0accd1438be1a8d29dfdb99ce87285`

## opencode-logo-light.svg

- Source: https://opencode.ai/brand/files/opencode-logo-light.svg
- Kit page: https://opencode.ai/brand
- Downloaded: 2026-12-02
- Terms: https://opencode.ai/brand. "OpenCode and the OpenCode logo are trademarks of Anomaly."
- Constraints: keep the 4:5 ratio; do not stretch or recolor; dark logo on light backgrounds; do not put the grey two-tone logo on a colored background; clear space of two strokes.
- sha256: `0192e1384d474d2d2d4fef81c02bf6aa0d75d2d47b28a529e86c01a1664c842a`

## gemini-color.svg (pending official asset)

- Official source tried: https://partnermarketinghub.withgoogle.com/brands/google-gemini/brand-introduction/ (target of https://about.google/brand-resource-center/). It redirects to `/login/?next=...`: login required, no public download.
- Not replaced by another source. The file is still the LobeHub asset from `@lobehub/icons-static-svg` 1.107.0 (https://github.com/lobehub/lobe-icons), distributed under the MIT License below, which applies to `gemini-color.svg` only.
- sha256: `8ab0a9bafec11f7e69bcb9fc4ffd8f1bc927d1ddcbbb6ff36dee5ae8b5a9d602`

### LobeHub MIT License (gemini-color.svg only)

MIT License

Copyright (c) 2023 LobeHub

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

## Lint

`biome.json` in this folder (nested Biome config) turns off `a11y/noSvgWithoutTitle` for the SVG files here only, so the official assets stay byte-identical; they render through `<img alt="" aria-hidden>`.
