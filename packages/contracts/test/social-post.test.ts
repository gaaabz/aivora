import { describe, expect, it } from "vitest"

import {
  META_ORIGINS,
  parseBrandPost,
  postLink,
  socialNetwork,
  TIKTOK_ORIGINS,
} from "../src/index.ts"

const IG = "https://www.instagram.com"
const FB = "https://www.facebook.com"
const TT = "https://www.tiktok.com"

describe("the link of a post", () => {
  it("is the same for every way to open the same post", () => {
    for (const path of [
      "/p/Ab-1_/",
      "/sol.pan/p/Ab-1_/?img_index=2",
      "/reel/Ab-1_",
      "/reels/Ab-1_/#x",
    ]) {
      expect(postLink(IG + path)).toBe(`${IG}/p/Ab-1_/`)
    }
    expect(postLink(`${FB}/sol/posts/pfbid0A?__cft__[0]=x`)).toBe(`${FB}/sol/posts/pfbid0A`)
    expect(postLink(`${FB}/photo.php?set=a&fbid=12`)).toBe(`${FB}/photo?fbid=12`)
    expect(postLink(`${FB}/permalink.php?id=2&story_fbid=1&x=3`)).toBe(
      `${FB}/permalink.php?story_fbid=1&id=2`,
    )
    expect(postLink(`${TT}/@sol.pan/video/73?lang=es`)).toBe(`${TT}/@sol.pan/video/73`)
  })

  it("stays the same when it is read again", () => {
    for (const link of [
      `${IG}/p/A/`,
      `${FB}/sol/posts/9`,
      `${FB}/photo?fbid=12`,
      `${FB}/reel/12`,
      `${TT}/@sol/photo/73`,
    ]) {
      expect(postLink(link)).toBe(link)
    }
  })

  it("is nothing for a profile, another site or something that is not a link", () => {
    for (const input of [
      `${IG}/sol/`,
      `${IG}/reels/audio/1/`,
      `${FB}/sol`,
      `${FB}/photo/?set=a`,
      `${TT}/@sol`,
      "http://www.instagram.com/p/A/",
      "https://www.instagram.com.evil.test/p/A/",
      "https://www.instagram.com@evil.test/p/A/",
      "javascript:alert(1)",
      undefined,
    ]) {
      expect(postLink(input)).toBeUndefined()
    }
  })
})

describe("the network of a page", () => {
  it("leaves out messages, settings and Business Suite", () => {
    expect(socialNetwork(`${IG}/sol/`)).toBe("instagram")
    expect(socialNetwork(FB)).toBe("facebook")
    for (const url of [
      `${IG}/direct/inbox/`,
      `${FB}/messages/t/1`,
      "https://business.facebook.com/",
    ]) {
      expect(socialNetwork(url)).toBeUndefined()
    }
  })

  it("keeps TikTok out of the sites used to publish", () => {
    for (const origin of TIKTOK_ORIGINS) expect(META_ORIGINS).not.toContain(origin)
  })
})

describe("a post for the brand", () => {
  const post = {
    clientId: "sol",
    source: "own",
    network: "instagram",
    text: "Hola",
    link: `${IG}/p/A/`,
    image: "aa",
  }

  it("takes only a clean link of its own network and a short text", () => {
    expect(parseBrandPost(post)).toEqual({
      ok: true,
      value: {
        clientId: "sol",
        image: "aa",
        value: {
          kind: "reference",
          source: "own",
          network: "instagram",
          text: "Hola",
          link: post.link,
        },
      },
    })
    expect(parseBrandPost({ ...post, link: undefined }).ok).toBe(true)
    for (const change of [
      { link: `${IG}/p/A/?token=1` },
      { network: "tiktok" },
      { source: "otra" },
      { text: "a".repeat(3001) },
      { clientId: "../sol" },
      { image: 1 },
    ]) {
      expect(parseBrandPost({ ...post, ...change }).ok).toBe(false)
    }
  })
})
