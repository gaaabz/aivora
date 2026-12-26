export const SOCIAL_NETWORKS = ["instagram", "facebook", "tiktok"] as const
export type SocialNetwork = (typeof SOCIAL_NETWORKS)[number]

const PAGE = /^https:\/\/www\.(instagram|facebook|tiktok)\.com(\/[^?#\s]*)?(\?[^#\s]*)?(?:#\S*)?$/
const PRIVATE_SECTIONS = new Set(["direct", "messages", "accounts", "settings", "setting"])
const LINK_LENGTH = 500
const FACEBOOK_POST =
  /^\/(?:(?:groups\/)?[^/]+\/posts\/.+|groups\/[^/]+\/permalink\/\d+|[^/]+\/(?:photos|videos)\/(?:[^/]+\/)*\d+|reel\/\d+|share\/[prv]\/[^/]+)$/
const FACEBOOK_IDS: Readonly<Record<string, readonly string[]>> = {
  "/permalink.php": ["story_fbid", "id"],
  "/story.php": ["story_fbid", "id"],
  "/photo": ["fbid"],
  "/photo.php": ["fbid"],
  "/watch": ["v"],
}

interface SocialPage {
  readonly network: SocialNetwork
  readonly path: string
  readonly query: string
}

function socialPage(input: unknown): SocialPage | undefined {
  const [, name, path = "/", query = ""] = (typeof input === "string" && PAGE.exec(input)) || []
  const network = SOCIAL_NETWORKS.find((known) => known === name)
  return network === undefined ? undefined : { network, path, query }
}

export function socialNetwork(input: unknown): SocialNetwork | undefined {
  const page = socialPage(input)
  const section = page?.path.split("/")[1]?.toLowerCase() ?? ""
  return PRIVATE_SECTIONS.has(section) ? undefined : page?.network
}

function facebookPath({ path: full, query }: SocialPage): string | undefined {
  const path = full.replace(/\/+$/, "")
  if (FACEBOOK_POST.test(path)) return path
  const names = FACEBOOK_IDS[path]
  const ids = names?.map((name) => new RegExp(`[?&](${name}=\\w+)(?:&|$)`).exec(query)?.[1])
  return ids === undefined || ids.includes(undefined)
    ? undefined
    : `${path === "/photo.php" ? "/photo" : path}?${ids.join("&")}`
}

function postPath(page: SocialPage): string | undefined {
  switch (page.network) {
    case "facebook":
      return facebookPath(page)
    case "instagram": {
      const id = /^\/(?:[\w.]+\/)?(?:p|reels?|tv)\/([\w-]+)/.exec(page.path)?.[1]
      return id === undefined || id === "audio" ? undefined : `/p/${id}/`
    }
    case "tiktok":
      return /^\/@[\w.-]+\/(?:video|photo)\/\d+/.exec(page.path)?.[0]
  }
}

export function postLink(input: unknown): string | undefined {
  const page = socialPage(input)
  const path = page === undefined ? undefined : postPath(page)
  const link = path === undefined ? undefined : `https://www.${page?.network}.com${path}`
  return link === undefined || link.length > LINK_LENGTH ? undefined : link
}
