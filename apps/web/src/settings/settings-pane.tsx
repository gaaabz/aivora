import type { JSX } from "react"

import { isRemote, OnlyOnComputer } from "@/remote/only-on-computer"
import { RoutinesPane } from "@/routines/routines-pane"

import { AppearancePane } from "./panes/appearance-pane"
import { AppsPane, type AppsPaneProps } from "./panes/apps-pane"
import { ArchivedPane } from "./panes/archived-pane"
import { ClientsPane, type ClientsPaneProps } from "./panes/clients-pane"
import { DevicesPane } from "./panes/devices-pane"
import { GeneralPane } from "./panes/general-pane"
import { KeysPane } from "./panes/keys-pane"
import { MemoryPane } from "./panes/memory-pane"
import { NotificationsSection } from "./panes/notifications-pane"
import { ProvidersPane } from "./panes/providers-pane"
import { SkillsPane } from "./panes/skills-pane"
import { VaultPane } from "./panes/vault-pane"
import { VideoPane } from "./panes/video-pane"
import { VoicePane } from "./panes/voice-pane"
import { type SettingsPaneId, settingsPaneTitle } from "./settings-nav"

const COMPUTER_PANES: readonly SettingsPaneId[] = ["providers", "vault", "devices", "video", "apps"]

export function SettingsPane({
  pane,
  client,
  onClient,
  ...links
}: { readonly pane: SettingsPaneId } & ClientsPaneProps & AppsPaneProps): JSX.Element {
  if (isRemote() && COMPUTER_PANES.includes(pane)) {
    return <OnlyOnComputer title={settingsPaneTitle(pane)} />
  }
  switch (pane) {
    case "general":
      return <GeneralPane />
    case "appearance":
      return <AppearancePane />
    case "providers":
      return <ProvidersPane />
    case "clients":
      return <ClientsPane client={client} onClient={onClient} />
    case "vault":
      return <VaultPane />
    case "memory":
      return <MemoryPane />
    case "skills":
      return <SkillsPane />
    case "video":
      return <VideoPane />
    case "notif":
      return <NotificationsSection />
    case "keys":
      return <KeysPane />
    case "apps":
      return <AppsPane {...links} />
    case "voice":
      return <VoicePane onPaneChange={links.onPaneChange} />
    case "devices":
      return <DevicesPane />
    case "routines":
      return <RoutinesPane />
    case "archived":
      return <ArchivedPane />
  }
}
