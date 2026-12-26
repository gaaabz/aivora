# Network logos: sources

Every file is the unmodified asset from the brand's official kit, except TikTok (pending, see below). Download date of all official files: 2026-12-02. The brand marks belong to their respective owners.

## instagram-glyph-white.svg

- Source: https://www.meta.com/brand/resources/instagram/instagram-brand/ (Instagram Brand Resource Center, "Logo pack": `IG_brand_asset_pack_2023.zip`, reached from https://about.meta.com/brand/resources/instagram/)
- Kit file: `01 Static Glyph/02 White Glyph/Instagram_Glyph_White.svg`
- Downloaded: 2026-12-02
- Terms: https://www.meta.com/brand/resources/instagram/instagram-brand/. "Anyone using Instagram's assets should only use the logos and screenshots found on our Brand Resource Center site and follow these guidelines."
- Constraints: use as provided, white glyph, no recolor; drawn on the Instagram gradient tile.
- sha256: `3347813e9e8f082cdf48495818bd370ccff94b687efb8aa1c8a7b36cfcfb8291`

## facebook-logo-secondary.png

- Source: https://www.meta.com/brand/resources/facebook/logo/ (Facebook Brand Resource Center, `Facebook-Brand-Asset-Pack.zip`, reached from https://about.meta.com/brand/resources/facebook/logo/). The pack ships PNG and AI only, no SVG.
- Kit file: `Facebook Brand Asset Pack/Logo/Secondary Logo/Facebook_Logo_Secondary.png`
- Downloaded: 2026-12-02
- Terms: https://www.meta.com/brand/resources/facebook/logo/
- Constraints: "A white logo on a Facebook Blue background is our secondary logo use."; "Do not recolor our logo to your own brand colors."; do not use "just the 'f' from our logo"; no outline, drop shadow or other effects. Drawn on the Facebook blue tile.
- sha256: `eed4f69a017b533e7115397e47b6ba75077d0af5fb13369c0c5e819694ceef57`

## linkedin-inbug-white.png

- Source: https://brand.linkedin.com/downloads (kit: https://content.linkedin.com/content/dam/me/business/en-us/amp/xbu/linkedin-revised-brand-guidelines/logos/in-logo.zip). The kit ships PNG only, no SVG.
- Kit file: `in-logo/InBug-White.png`
- Downloaded: 2026-12-02
- Terms: https://brand.linkedin.com/policies. "LinkedIn is the owner of the LinkedIn trademark and the *[in] Logo"; use must be "consistent with applicable law" and not misleading.
- Constraints: use as provided, white [in] logo, no recolor; drawn on the LinkedIn blue tile.
- sha256: `ed22a5ab46c171e3449708ff34923de7298da00ac204c7f85444db05bf888791`

## tiktok (pending official asset)

- No file in this folder. `NetworkTile` keeps the Lucide `Music2Icon` for TikTok.
- Official source tried: https://www.tiktok.com/brand redirects to https://www.tiktokbrandhub.com/ (TikTok Brand Hub). It answers HTTP 200 with a JavaScript-only shell (same 317 KB document for `/logos`, `/downloads` and `/assets`), carries the `tlb-auth` login module, and exposes no static download link; `https://api.tiktokbrandhub.com/web-api/auth/me` answers `404 Not Found`.
- Also tried: https://www.tiktok.com/brand-guidelines (redirects to `https://www.tiktok.com/404?fromUrl=/brand-guidelines`), https://www.tiktok.com/about/brand (company page, no kit), https://newsroom.tiktok.com/en-us/brand-assets (redirects to the newsroom home, no kit), https://developers.tiktok.com/doc/getting-started-ui-guidelines (`404`).
- Not replaced by another source.

## Lint

`biome.json` in this folder (nested Biome config) turns off `a11y/noSvgWithoutTitle` for the SVG files here only, so the official assets stay byte-identical; they render through `<img alt="" aria-hidden>`.
