MIT License

Copyright (c) 2026 T3 Tools Inc.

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

---

## The copy's files (this table grows with the milestone)

Every file copied or ported from t3code is listed here with its upstream path and how it relates to
it. A file marked **byte-identical** is proved with `cmp` against the grant at
`<t3code>`; a file marked **ported** carries a header naming what it changed. A
copy directory whose every file is byte-identical is excluded from Biome in `biome.json`'s
`files.includes`, as `components/ui` and `components/chat` already were.

| Path here | Upstream path | Kind |
| --- | --- | --- |
| `apps/web/src/t3index.css` | `apps/web/src/index.css` | byte-identical (2735 lines) |
| `apps/web/src/components/ui/sidebar.tsx` | `apps/web/src/components/ui/sidebar.tsx` | byte-identical (1046 lines) |
| `apps/web/src/hooks/useResizeDrag.ts` | `apps/web/src/hooks/useResizeDrag.ts` | byte-identical |
| `apps/web/src/hooks/useMediaQuery.ts` | `apps/web/src/hooks/useMediaQuery.ts` | byte-identical |
| `apps/web/src/lib/accessibilityAnnouncements.ts` | `apps/web/src/lib/accessibilityAnnouncements.ts` | ported: the `m(msg(…))` wrapper dropped — the window has a copy table (`i18n/messages.ts`), not a message catalogue to extract into, and its two strings are not keys there, so they still read in English |
| `apps/web/src/hooks/useLocalStorage.ts` | `apps/web/src/hooks/useLocalStorage.ts` | reduced port: three helpers, no `effect` error class, no hook |
| `apps/web/src/hooks/useSettings.ts` | `apps/web/src/hooks/useSettings.ts` | stand-in, not a copy: one selector hook over a frozen default |
| `apps/web/src/t3-shims/effect-schema.ts` | `effect/Schema` (the package) | stand-in, not a copy: `Schema.Boolean` and `Schema.Finite` only |
| `apps/web/src/i18n/gt-shim.tsx` | `gt-react` (the package) | stand-in, not a copy: `useGT`/`msg` resolve a source string against the window's own Spanish copy table (`i18n/messages.ts`) and fill its `{name}` placeholders; `T` renders its children. No translation pipeline, no message extraction (D64) |
| `apps/web/src/i18n/messages.ts` | — | not a copy: the window's Spanish copy, keyed by the English source string the copy asks `gt-react` for (D64). Fixture data — a thread's title, a project's name — is deliberately absent |
| `apps/web/src/vendor/t3code/commandLabel.ts` | `packages/client-runtime/src/work-log/commandLabel.ts` | byte-identical (vendored in #127; the timeline's command names, #123) |
| `apps/web/src/vendor/t3code/pendingUserInput.ts` | `packages/client-runtime/src/state/pendingUserInput.ts` | byte-identical (vendored in #127; the agent question answers, #125) |
| `apps/web/src/vendor/t3code/claudeCompaction.ts` | `packages/shared/src/claudeCompaction.ts` | byte-identical (vendored in #127; the Claude resume compaction question, #125) |
| `apps/web/src/vendor/t3code/contextWindow.ts` | `apps/web/src/lib/contextWindow.ts` | byte-identical (vendored in #127; the composer context meter, #126) |

### T2 — the sidebar (`apps/web/src/t3ui/sidebar/`)

| Path here | Upstream path | Kind |
| --- | --- | --- |
| `apps/web/src/t3ui/sidebar/T3Wordmark.tsx` | `apps/web/src/components/T3Wordmark.tsx` | byte-identical (12 lines) |
| `apps/web/src/t3ui/sidebar/sidebarRowLayout.ts` | `apps/web/src/components/sidebar/sidebarRowLayout.ts` | ported: byte-identical until T11 except one deviation, a header naming the upstream path — the `branch` case of `sidebarRowItemFlexClassName` is gone with the row-layout item it served (D61), so the `cmp` proof below no longer covers this file |
| `apps/web/src/t3-shims/client-runtime-thread-row-layout.ts` | `packages/client-runtime/src/threadRowLayout.ts` | copied whole at first; three deviations: one import line changed (`gt-i18n`'s `msg` → a local identity `msg`), the `branch` and `terminals` items removed from `SIDEBAR_ROW_ITEMS`, from `SIDEBAR_ROW_ITEM_FORMS` and from both default layouts (D61), and the `pullRequest` and `issues` items removed the same way with the badges they placed (D66) |
| `apps/web/src/t3ui/sidebar/SidebarStageBackdrop.tsx` | `apps/web/src/components/SidebarStageBackdrop.tsx` | ported: the stage label is an argument, not an atom |
| `apps/web/src/t3ui/sidebar/SidebarChrome.tsx` | `apps/web/src/components/sidebar/SidebarChrome.tsx` | ported: update pills, host pressure, undo notice, PR/issue entries and the keybinding registry dropped |
| `apps/web/src/t3ui/sidebar/SidebarThreadHeader.tsx` | `apps/web/src/components/sidebar/SidebarThreadHeader.tsx` | ported: the labels and placeholders stay upstream's calls and are answered by the copy table (`~/i18n/messages.ts`); `data-chat-sidebar-new` is added for the acceptance harness, and the new-thread action is drawn disabled with its reason when the caller has no draft to open (D65) |
| `apps/web/src/t3ui/sidebar/SidebarProjectFolderHeader.tsx` | `apps/web/src/components/sidebar/SidebarProjectFolderHeader.tsx` | ported: `ProjectFavicon` imported from `../header/ProjectFavicon` (T4 of the parity slice), so the project's favicon or monogram is drawn; `groupIconFallbacks` over a group's member projects is not ported (D39), the dot is a prop, the copy (including the dot's accessible labels) comes from `~/i18n/messages.ts`, and the new-thread pen is drawn disabled with its reason (D65) |
| `apps/web/src/t3ui/sidebar/SidebarListMarkers.tsx` | `apps/web/src/components/sidebar/SidebarListMarkers.tsx` | ported: the markers are sortable items (`useSortable`, upstream's layout animation and drag-disabled object); `sidebarMarkerId` and `SidebarListMarker` are declared beside the marker instead of in a `Sidebar.logic` port (T7) |
| `apps/web/src/t3ui/sidebar/SidebarThreadRow.tsx` | `apps/web/src/components/sidebar/SidebarThreadRow.tsx` | ported: every variant and branch drawn (card, folder, folder-multiline, slim, search result, hover card, provider stack over `ProviderInstanceIcon`, pin/settle/snooze buttons, file-drop ring); `ProjectFavicon` and `EnvironmentMachineIcon` imported from their own ports; `SortableThreadRow`, `useSortable` and the drop-verb rule are upstream's (T7), with dnd-kit's `attributes` spread on the row surface where upstream spreads `listeners` only; **the terminal status badge and the branch/worktree markers are removed by product decision (D60), and so are the pull-request and issue badges (D66), in the row and in the hover card**, and the five class literals they took with them are declared omissions in `odd/t3-parity/sidebar.json`; no stores, router, git queries or snooze gate — see the file header for every deviation |
| `apps/web/src/t3ui/sidebar/Sidebar.tsx` | `apps/web/src/components/Sidebar.tsx` | ported: the tree's composition plus the pinned shelf's cards and the search result rows, over `./fixture.ts`; `DndContext`, `SortableContext`, the pointer sensor, the modifiers and the commit-on-drop are upstream's (T7) at a reduced projection (no `Sidebar.pointer.ts`, `Sidebar.drag.ts`, motion, shift guard or context drag), the session's order is local state; no stores, router or row actions |
| `apps/web/src/t3ui/sidebar/mainAppLocation.ts` | `apps/web/src/components/sidebar/mainAppLocation.ts` | ported: the two path predicates only (no router history) |
| `apps/web/src/t3ui/sidebar/fixture.ts` | — | not a copy: the fixture this copy draws, including the facts a card's extra lines and its hover card name, and the two facts the marks read — a provider entry's `driverKind` and a project's `faviconUrl`. It carries no branch, worktree or terminal fact, because no row draws one (D60) |

### T3 — the header (`apps/web/src/t3ui/header/`, `apps/web/src/components/header/`)

| Path here | Upstream path | Kind |
| --- | --- | --- |
| `apps/web/src/t3ui/header/ChatHeader.tsx` | `apps/web/src/components/chat/ChatHeader.tsx` | ported: no data layer — `canOperateThread`, `onRenameThread`, `threadActions`, `newThreadInProjectUnavailableReason` and the project arrive as props; the thread menu is drawn here from that list (rename runs, the rest say why they cannot — D62); `GuestShareIndicator` dropped |
| `apps/web/src/t3ui/header/PanelLayoutControls.tsx` | `apps/web/src/components/chat/PanelLayoutControls.tsx` | ported: `ThreadPanelPresentation` declared here; the four `gt()` placeholders written out |
| `apps/web/src/t3ui/header/ProjectFavicon.tsx` | `apps/web/src/components/ProjectFavicon.tsx` | ported: the resolved URL is a field, not an atom, and an expired one is re-signed only if the caller passes the handler |
| `apps/web/src/t3ui/header/ProjectMonogram.tsx` | `apps/web/src/components/ProjectMonogram.tsx` | ported: the icon colour union comes from `./projectIconColors` |
| `apps/web/src/t3ui/header/WorkspaceBreadcrumb.tsx` | `apps/web/src/components/WorkspaceBreadcrumb.tsx` | ported: `cn` follows this tree's alias, `~/lib/utils` |
| `apps/web/src/t3ui/header/projectFavicon.ts` | `packages/shared/src/projectFavicon.ts` | ported: the two questions `ProjectFavicon` asks, verbatim |
| `apps/web/src/t3ui/header/projectIconColors.ts` | `apps/web/src/projectIconColors.ts` | ported: the colour table; `ProjectIconColor` written out as eighteen literals |
| `apps/web/src/t3ui/header/projectIdentity.ts` | `apps/web/src/projectIdentity.ts` | ported: `ProjectIconColor` from `./projectIconColors` |
| `apps/web/src/t3ui/header/fixture.ts` | — | not a copy: the projects, the thread and the parent link the header draws |
| `apps/web/src/t3ui/header/index.ts` | — | not a copy: the area's exports and its mounting note |
| `apps/web/src/components/header/lucideIconByName.ts` | `apps/web/src/lib/lucideIconByName.ts` | byte-identical |
| `apps/web/src/components/header/projectMonogram.ts` | `packages/shared/src/projectMonogram.ts` | byte-identical |

### T4 — the right panel (`apps/web/src/t3ui/rightpanel/`, `apps/web/src/components/rightpanel/`)

| Path here | Upstream path | Kind |
| --- | --- | --- |
| `apps/web/src/t3ui/rightpanel/ChatRightPanel.tsx` | `apps/web/src/components/chat/ChatRightPanel.tsx` | ported: `usePreviewPanelInlineSize` is ported and called here (as upstream calls it), so the panel measures its own `inlineSize`; upstream's 540px default becomes the thread-details panel's own declared width, and `layoutControls` reaches the sheet branch only (D45) |
| `apps/web/src/t3ui/rightpanel/RightPanelTabs.tsx` | `apps/web/src/components/RightPanelTabs.tsx` | ported: the browser-preview machinery dropped, and `PreviewPanelShell` — ported separately under `components/preview/` — is what this file renders into (T6); `SortableTabList`, the tab strategy, the group-drag attribute and the reorder are upstream's (T7) over a session order (D52); the store and router reads replaced by fixture props |
| `apps/web/src/t3ui/rightpanel/RightPanelSheet.tsx` | `apps/web/src/components/RightPanelSheet.tsx` | ported: the primitive imports by root alias |
| `apps/web/src/t3ui/rightpanel/ThreadDetailsPanel.tsx` | `apps/web/src/components/chat/ThreadDetailsPanel.tsx` | ported: `useClientSettings`, `useProject`, `useServerConfigs` and the filesystem environment replaced by props |
| `apps/web/src/t3ui/rightpanel/ThreadDetailsCard.tsx` | `apps/web/src/components/chat/ThreadDetailsCard.tsx` | ported: `useRightPanelStore` dropped, `mode` is a prop |
| `apps/web/src/t3ui/rightpanel/ThreadDetailsBlocks.tsx` | `apps/web/src/components/chat/ThreadDetailsBlocks.tsx` | ported: `DndContext`, `SortableContext`, both sensors (pointer and keyboard), the grip, the drop line, the `data-dragging` state and the overlay are upstream's (T7); the committed order is the component's session state, the settings write is a callback, and `ThreadDetailsBlockGrip` is upstream's `BlockGrip` with the sortable bag as props |
| `apps/web/src/t3ui/rightpanel/ThreadDetailsControl.tsx` | `apps/web/src/components/chat/ThreadDetailsControl.tsx` | ported: `Var` written out — the shim exports `T` but no `Var` component, so `ThreadDetailsMoreButton` prints the count in upstream's wording instead of holding it in a placeholder |
| `apps/web/src/t3ui/rightpanel/ThreadDetailsUsage.tsx` | `apps/web/src/components/chat/ThreadDetailsUsage.tsx` | ported: `@t3tools/shared/usageLimits` and `ThreadDetailsUsage.logic` dropped |
| `apps/web/src/t3ui/rightpanel/ThreadDetailsTasks.tsx` | `apps/web/src/components/chat/ThreadDetailsTasks.tsx` | ported: `@t3tools/contracts`' plan types declared locally |
| `apps/web/src/t3ui/rightpanel/ThreadDetailsMachineLoad.tsx` | `apps/web/src/components/chat/ThreadDetailsMachineLoad.tsx` | ported: live host resources read from the fixture |
| `apps/web/src/t3ui/rightpanel/ThreadDetailsItemsMenu.tsx` | `apps/web/src/components/chat/ThreadDetailsItemsMenu.tsx` | ported: client settings replaced by props |
| `apps/web/src/t3ui/rightpanel/ThreadDetailsPrRow.tsx` | `apps/web/src/components/chat/ThreadDetailsPrRow.tsx` | ported: the pull-request environment, its queries and the merge/watch commands dropped |
| `apps/web/src/t3ui/rightpanel/ThreadDetailsPrRows.tsx` | `apps/web/src/components/chat/ThreadDetailsPrRows.tsx` | ported: `useQuietThreadShell`, `useProjects` and the watch command dropped |
| `apps/web/src/t3ui/rightpanel/ThreadDetailsIssueRows.tsx` | `apps/web/src/components/chat/ThreadDetailsIssueRows.tsx` | ported: `useLinkedIssueDetail` and the server configs dropped |
| `apps/web/src/t3ui/rightpanel/ThreadRelationshipsControl.tsx` | `apps/web/src/components/chat/ThreadRelationshipsControl.tsx` | ported: every orchestrator read dropped; lineage and side chats are props, each row carrying the provider its mark is drawn from; `ThreadRelationshipIcon` is inlined from `chat/ThreadRelationshipIcon.tsx` and draws `ProviderInstanceIcon` for the rows that name a driver |
| `apps/web/src/t3ui/rightpanel/ThreadRepositorySections.tsx` | `apps/web/src/components/chat/ThreadRepositorySections.tsx` | ported: the vcs status query dropped; repositories are a prop |
| `apps/web/src/t3ui/rightpanel/ThreadServersPanel.tsx` | `apps/web/src/components/chat/ThreadServersPanel.tsx` | ported: port discovery and the preview open command dropped |
| `apps/web/src/t3ui/rightpanel/ThreadAutomationsPanel.tsx` | `apps/web/src/components/chat/ThreadAutomationsPanel.tsx` | ported: the scheduled-task commands and the live flag dropped |
| `apps/web/src/t3ui/rightpanel/threadDetailsItems.ts` | `apps/web/src/components/chat/threadDetailsItems.ts` | ported: `ClientSettings` narrowed to the three fields the card reads; `arrayMove` is `@dnd-kit/sortable`'s, as upstream's is (T7) |
| `apps/web/src/t3ui/rightpanel/CopiedRightPanel.tsx` | — | not a copy: the mountable tab strip and details card over `./fixture.ts` |
| `apps/web/src/t3ui/rightpanel/fixture.ts` | — | not a copy: the panel's facts, including the provider instance a relationship row ran on (the fact its mark is drawn from) |
| `apps/web/src/t3ui/rightpanel/index.ts` | — | not a copy: the area's exports |
| `apps/web/src/components/rightpanel/ThreadDetailsSection.tsx` | `apps/web/src/components/chat/ThreadDetailsSection.tsx` | byte-identical |
| `apps/web/src/components/rightpanel/threadDetailsPanelStyles.ts` | `apps/web/src/components/chat/threadDetailsPanelStyles.ts` | byte-identical |

### T5 — the conversation and the composer (`apps/web/src/t3ui/{conversation,composer}/`,
`apps/web/src/components/conversation/`)

| Path here | Upstream path | Kind |
| --- | --- | --- |
| `apps/web/src/t3ui/conversation/ChatCanvas.tsx` | `apps/web/src/components/chat/ChatCanvas.tsx` | ported: no canvas store, no right panel, no preview; the measurement is local state |
| `apps/web/src/t3ui/conversation/ChatCanvasContext.ts` | `apps/web/src/components/chat/ChatCanvasContext.ts` | ported: the layout-engine fields dropped with the engine |
| `apps/web/src/t3ui/conversation/MessagesTimeline.tsx` | `apps/web/src/components/chat/MessagesTimeline.tsx` | ported: `LegendList` dropped (a plain column), the minimap drawn without its model, the find bar and citations gone; all 77 class literals |
| `apps/web/src/t3ui/conversation/ThreadTimeline.tsx` | `apps/web/src/components/chat/ThreadTimeline.tsx` | ported: the entries are Aivora's rows; the remembered-timeline cache dropped |
| `apps/web/src/t3ui/conversation/TimelineAssistantRows.tsx` | `apps/web/src/components/chat/TimelineAssistantRows.tsx` | ported: no turn items; the published things are named frames |
| `apps/web/src/t3ui/conversation/TimelineRowParts.tsx` | `apps/web/src/components/chat/TimelineRowParts.tsx` | ported: `createdAt` and `timestampFormat` replaced by the row's sequence |
| `apps/web/src/t3ui/conversation/TimelineUserMessageRow.tsx` | `apps/web/src/components/chat/TimelineUserMessageRow.tsx` | ported: the message is a row, not a turn item; attachments are drawn from the fixture, the citation clipboard and inline editing are inert; all 100 class literals |
| `apps/web/src/t3ui/conversation/TimelineWorkEntryRow.tsx` | `apps/web/src/components/chat/TimelineWorkEntryRow.tsx` | ported: the entry is one of Aivora's work rows; its detail and disclosures come from the fixture; all 45 class literals |
| `apps/web/src/t3ui/conversation/fixture.ts` | — | not a copy: the facts Aivora's row model does not carry, and the row kinds it has no kind for |
| `apps/web/src/t3ui/conversation/frames.tsx` | — | not a copy: the named frames drawn where a published thing cannot be opened |
| `apps/web/src/t3ui/conversation/timelineRow.ts` | — | not a copy: the seam between `~/chat/model/rows` and the ports |
| `apps/web/src/t3ui/conversation/MessageBody.tsx` | — | not a copy: t3code's Markdown renderer, called with t3code's props per author |
| `apps/web/src/t3ui/conversation/index.ts` | — | not a copy: the area's exports and its mounting note |
| `apps/web/src/t3ui/composer/ComposerControlsBar.tsx` | `apps/web/src/components/chat/ComposerControlsBar.tsx` | ported: the provider model picker's state layer dropped; the trigger and the picker draw the model's own mark through `ProviderInstanceIcon` over `./catalogue.ts` (T3), and the picker's model row is drawn but not selectable because the catalogue holds one model (D37) |
| `apps/web/src/t3ui/composer/ChatComposer.tsx` | — | not a copy: authored over `chat/ChatComposer.tsx`'s card class strings; a `textarea`, no editor. T8 wired the `/` and `@` drawers, the attachment strip and the primary action into it: Queue is performed locally, Stop and Steer are drawn and say they cannot be performed (D53, D58) |
| `apps/web/src/t3ui/composer/send.ts` | — | not a copy: carried from the adapted composer (S4), not from t3code |
| `apps/web/src/t3ui/composer/catalogue.ts` | — | not a copy: the model name and level the trigger prints, because no provider reports them |
| `apps/web/src/t3ui/composer/index.ts` | — | not a copy: the area's exports and its mounting note |
| `apps/web/src/components/conversation/ComposerControl.tsx` | `apps/web/src/components/chat/ComposerControl.tsx` | byte-identical |
| `apps/web/src/components/conversation/ComposerSurface.tsx` | `apps/web/src/components/chat/ComposerSurface.tsx` | byte-identical |
| `apps/web/src/components/conversation/DiffStatLabel.tsx` | `apps/web/src/components/chat/DiffStatLabel.tsx` | byte-identical |
| `apps/web/src/components/conversation/TimelineOverlays.tsx` | `apps/web/src/components/chat/TimelineOverlays.tsx` | byte-identical |
| `apps/web/src/components/conversation/TimelineSystemDivider.tsx` | `apps/web/src/components/chat/TimelineSystemDivider.tsx` | byte-identical |
| `apps/web/src/components/conversation/WorkLog.tsx` | `apps/web/src/components/chat/WorkLog.tsx` | byte-identical |

### T1 of the parity slice — dark mode (`apps/web/src/t3ui/theme/`)

| Path here | Upstream path | Kind |
| --- | --- | --- |
| `apps/web/src/t3ui/theme/useTheme.ts` | `apps/web/src/hooks/useTheme.ts` | ported: reduced to the standard palette — `themePalette.ts` (named and custom palettes, `culori`, the inline `--app-theme-*` variables), the theme halves, the theme preview, the desktop-shell sync and the `index.html` boot script dropped; one storage key (`t3code:theme-appearance-mode`), one writer (`setAppearanceMode`), plain errors instead of `effect`'s |
| `apps/web/src/t3ui/theme/AppearanceControl.tsx` | — | not a copy: upstream's `APPEARANCE_OPTIONS` (`components/CommandPaletteThemeItems.tsx`) and the `aria-pressed` shape of `ThemeSettings.tsx`'s mode tiles, composed as three of the rail's own buttons because the settings page and the command palette are not part of this copy. The group is a `fieldset` named by a visually hidden `legend` rather than upstream's `div role="group"` with an `aria-label` (D34) |

### T2 of the parity slice — the type scale (`apps/web/src/t3ui/theme/`)

| Path here | Upstream path | Kind |
| --- | --- | --- |
| `apps/web/src/t3ui/theme/appearanceFonts.ts` | `apps/web/src/appearanceFonts.ts` | ported: the list-marker probe only — `LIST_MARKER_PROBE_TEXT`, `PROBE_FONT_SIZE`, `DEFAULT_SANS_FONT_STACK`, the `<width / 16>em` value and the remove-on-failure branch. `applyAppearanceFontVariables`' size, family, smoothing and `--diffs-font-size` writes stay out: this window has no settings surface to read those preferences from, so the sizes are declared once in `apps/web/src/styles.css` |
| `apps/web/src/t3ui/composer/ChatComposer.tsx` | `apps/web/src/components/ComposerPromptEditorTiptap.tsx`, `apps/web/src/components/chat/ChatComposer.tsx` | already an authored card over upstream's class strings (T5 of the copy slice); its field's type is now upstream's own prompt literal from `ComposerPromptEditorTiptap.tsx`, `font-(family-name:--font-composer,var(--font-sans)) text-(length:--font-size-prompt,var(--text-sm))` |

### T3 of the parity slice — the agents' marks (`apps/web/src/t3ui/marks/`)

| Path here | Upstream path | Kind |
| --- | --- | --- |
| `apps/web/src/t3ui/marks/ProviderInstanceIcon.tsx` | `apps/web/src/components/chat/ProviderInstanceIcon.tsx` | ported: `providerClients` not ported, so the package-icon branch is absent and its two bundled branches answer instead; `AcpRegistryAgentIcon` reduced to its tile and its fallback glyph (no allowlisted CDN fetch, no `caches`, no object URL, no colour filter, and `resolveProviderInstanceAcpRegistryIconUrl` stays out with `@t3tools/contracts`); `ProviderDriverKind` declared locally |
| `apps/web/src/t3ui/marks/providerInstanceDisplay.ts` | `packages/client-runtime/src/state/providerInstanceDisplay.ts` | ported: `providerInstanceInitials`, `normalizeProviderAccentColor`, `providerAccentForegroundColor` and `shouldShowInstanceBadge`; `resolveProviderInstanceDisplayName` stays out (it reads `@t3tools/contracts`' display-name table), and the two non-null assertions are written as guards |
| `apps/web/src/t3ui/marks/providerGlyphs.tsx` | `apps/web/src/components/Icons.tsx` (lines 423-486 and line 66) | a verbatim fragment, not a port of the 553-line icon set: the six brand glyphs `PROVIDER_ICON_BY_PROVIDER` names (`OpenAI`, `ClaudeAI`, `AntigravityIcon`, `OpenRouterIcon`, `OllamaIcon`, `AnthropicIcon`) plus `ACPRegistryIcon`, and — since T4 — `LinuxIcon`, which `EnvironmentMachineIcon` names. Byte for byte apart from this tree's Biome (no semicolons) and `aria-hidden="true"` on each `<svg>`; the `LinuxIcon` path was compared against upstream's (`md5` of the `d` attribute, identical) |
| `apps/web/src/t3ui/marks/index.ts` | — | not a copy: the area's exports and its mounting note |

### T4 of the parity slice — the marks where the sidebar and the panel name an agent (`apps/web/src/t3ui/marks/`)

| Path here | Upstream path | Kind |
| --- | --- | --- |
| `apps/web/src/t3ui/marks/EnvironmentMachineIcon.tsx` | `apps/web/src/components/EnvironmentMachineIcon.tsx` | ported: `ICON_BY_KIND`, `MacMiniIcon`, `MacStudioIcon`, `LucideLike`, `environmentMachineIcon`, `EnvironmentMachineIcon` and `ENVIRONMENT_MACHINE_KIND_LABELS`; `EnvironmentMachineKind` declared locally (upstream's seven members), `LinuxIcon` from `./providerGlyphs`, and `msg()`'s labels written out. Registered in `odd/t3-parity/marks.json` |
| `apps/web/src/t3ui/marks/ProviderInstanceIcon.tsx`, `providerGlyphs.tsx` | (as above) | unchanged APIs; `providerGlyphs.tsx` gained `LinuxIcon` for the port above |

### T6 of the parity slice — the panel's resize and maximise shell (`apps/web/src/components/preview/`, `apps/web/src/hooks/`)

| Path here | Upstream path | Kind |
| --- | --- | --- |
| `apps/web/src/components/preview/PreviewPanelShell.tsx` | `apps/web/src/components/preview/PreviewPanelShell.tsx` | ported: every class literal present (12), `workspaceAreaProps`/`canReturnFocusTo` imported from `~/lib/workspaceFocus`, `gt-react` mapped to the identity shim, the two layout effects' dependency lists trimmed of the stable `hostRef` (Biome's `useExhaustiveDependencies`), and a `biome-ignore` on the host recording that its role arrives in a conditional spread. `preventThumbButtonFocus`/`takeThumbButtonNavigation`/`dispatchPreviewAction` stay the caller's (`onMouseDown`/`onMouseUp`) and this copy passes none. Registered in `odd/t3-parity/rightpanel.json` |
| `apps/web/src/components/preview/RightPanelResizeHandle.tsx` | `apps/web/src/components/preview/RightPanelResizeHandle.tsx` | ported: both class literals and the `separator` strip, with a `biome-ignore` saying why it stays a `div` rather than an `<hr>` (it carries the hover/focus indicator span) |
| `apps/web/src/hooks/useResizableWidth.ts` | `apps/web/src/hooks/useResizableWidth.ts` | ported: `effect/Schema` through `~/t3-shims/effect-schema`, `./useLocalStorage`, `./useResizeDrag` and `./useStableCallback` this repository's own |
| `apps/web/src/hooks/usePreviewPanelInlineSize.ts` | `apps/web/src/hooks/usePreviewPanelInlineSize.ts` | ported: `minWidth` is an option (upstream hard-codes the browser preview's 360, and this panel states the width its own stylesheet declares); `container` is left unset, so `observeRow` takes upstream's own `host.parentElement` fallback; `../lib/observeResize` is the byte-identical copy |
| `apps/web/src/hooks/useStableCallback.ts` | `apps/web/src/hooks/useStableCallback.ts` | ported rather than `cmp`-identical: upstream's body with this tree's Biome formatting. The byte-identical form would need this path in `biome.json`'s `files.includes` excludes, and `biome.json` is outside the unit's surfaces; the body, names and comments are upstream's |
| `apps/web/src/lib/workspaceFocus.ts` | `apps/web/src/lib/workspaceFocus.ts` | reduced port: `workspaceAreaProps`, `canReturnFocusTo` and the four private predicates they need. The controller half (`createWorkspaceFocusController`, `moveWorkspaceFocus`, the router and right-panel-store reads, `FOCUS_BOUNDARY_SELECTOR`, `FOCUSABLE_SELECTOR`) is not ported — no surface in this window drives the F6 cycle |

The shell renders inside `apps/web/src/t3ui/rightpanel/RightPanelTabs.tsx`, which is where upstream
puts it, and it is fed by `ChatRightPanel.tsx`'s `usePreviewPanelInlineSize` call — upstream's own
arrangement, so no component grows a second upstream source.

The brand marks themselves are **Simple Icons (CC0)**, as the comment that travels with them in
upstream's `Icons.tsx` says; the Antigravity mark is a PNG carried inline as a `data:` URL. No
registry dependency was added for any of them — upstream draws every one of them from source, so
this copy does too, and nothing here is fetched at runtime.

Proved with:

```
cmp <t3code>/apps/web/src/index.css apps/web/src/t3index.css            # identical
cmp <t3code>/apps/web/src/components/ui/sidebar.tsx \
    apps/web/src/components/ui/sidebar.tsx                                                 # identical
cmp <t3code>/apps/web/src/hooks/useResizeDrag.ts \
    apps/web/src/hooks/useResizeDrag.ts                                                    # identical
cmp <t3code>/apps/web/src/hooks/useMediaQuery.ts \
    apps/web/src/hooks/useMediaQuery.ts                                                    # identical
cmp <t3code>/apps/web/src/components/T3Wordmark.tsx \
    apps/web/src/t3ui/sidebar/T3Wordmark.tsx                                               # identical
cmp <t3code>/apps/web/src/lib/lucideIconByName.ts \
    apps/web/src/components/header/lucideIconByName.ts                                    # identical
cmp <t3code>/packages/shared/src/projectMonogram.ts \
    apps/web/src/components/header/projectMonogram.ts                                      # identical
cmp <t3code>/apps/web/src/components/chat/ThreadDetailsSection.tsx \
    apps/web/src/components/rightpanel/ThreadDetailsSection.tsx                           # identical
cmp <t3code>/apps/web/src/components/chat/threadDetailsPanelStyles.ts \
    apps/web/src/components/rightpanel/threadDetailsPanelStyles.ts                        # identical
cmp <t3code>/apps/web/src/components/chat/ComposerControl.tsx \
    apps/web/src/components/conversation/ComposerControl.tsx                              # identical
cmp <t3code>/apps/web/src/components/chat/ComposerSurface.tsx \
    apps/web/src/components/conversation/ComposerSurface.tsx                              # identical
cmp <t3code>/apps/web/src/components/chat/DiffStatLabel.tsx \
    apps/web/src/components/conversation/DiffStatLabel.tsx                                # identical
cmp <t3code>/apps/web/src/components/chat/TimelineOverlays.tsx \
    apps/web/src/components/conversation/TimelineOverlays.tsx                             # identical
cmp <t3code>/apps/web/src/components/chat/TimelineSystemDivider.tsx \
    apps/web/src/components/conversation/TimelineSystemDivider.tsx                        # identical
cmp <t3code>/apps/web/src/components/chat/WorkLog.tsx \
    apps/web/src/components/conversation/WorkLog.tsx                                      # identical
```

### T8 of the parity slice — the composer's surfaces (`apps/web/src/t3ui/composer/`)

| Path here | Upstream path | Kind |
| --- | --- | --- |
| `apps/web/src/t3ui/composer/ComposerCommandMenu.tsx` | `apps/web/src/components/chat/ComposerCommandMenu.tsx` | ported: all 14 class literals of the drawer, the list, the empty state and a row. The thread, machine, model, pull-request and skill branches are absent (they read lists no surface in this window reports), so `PierreEntryIcon` is lucide's `FileIcon`/`FolderIcon` and `ComposerBanner.Surface` is a plain box on the card's own border. Registered in `odd/t3-parity/conversation.json` |
| `apps/web/src/t3ui/composer/ComposerPrimaryActions.tsx` | `apps/web/src/components/chat/ComposerPrimaryActions.tsx` | ported: every class literal of the file (24), including the pending-question row's spacing, the compact-before-send toggle, the stage backdrop's fill and `messageActionPillClassName`, which travel as named constants because this copy draws no branch for them. Stop, Steer, Queue and Send are upstream's own; only Queue can be performed here. Registered in `odd/t3-parity/conversation.json` |
| `apps/web/src/t3ui/composer/ComposerAttachmentStrip.tsx` | `apps/web/src/components/chat/ComposerAttachmentStrip.tsx` (lines 457-560 and 777-846) | ported fragment, **not** registered: `ComposerAttachButton` (the single-button branch, with `SharedTooltipTrigger` and the `translate-y-px` icon) and `ComposerAttachmentFileList` (all four of its class literals). The media row, the upload progress, the preview dialog, the re-attach markers and `ComposerAttachInput` are absent — nothing in this window can upload a file. Not in the registry for `providerGlyphs.tsx`'s reason (D38): the remaining literals belong to branches this copy does not draw |
| `apps/web/src/t3ui/composer/menu.ts` | `apps/web/src/composer-logic.ts`, `apps/web/src/components/chat/{composerSlashCommandSearch,composerCommandKey}.ts`, `packages/client-runtime/src/state/composerDispatch.ts` | ported: `detectComposerTrigger`, `ComposerTrigger`, `ComposerSlashCommand`, the prompt-position and query rules of the slash search, the menu branch of `onComposerCommandKey`, and `resolveComposerDispatchMode`/`alternateComposerDispatchAction` unchanged. Not registered: it carries no class literal (D43's precedent) |
| `apps/web/src/t3ui/composer/fixture.ts` | — | not a copy: the workspace entries the `@` menu lists, standing in for `useComposerPathSearch` and the environment's `ProjectEntry[]` |
| `apps/web/src/t3ui/composer/ChatComposer.tsx` | `apps/web/src/components/chat/ChatComposer.tsx` | already an authored card over upstream's card class strings (T5); T8 wires the drawers, the clip, the strip and the primary action into it. No `@tiptap/*` dependency was added: the field stays a `textarea`, because the acceptance harness drives it (see the file header) |

No dependency was added by T8, so no registry licence row is owed: the menu is the already-vendored
`components/ui/command` (Base UI), the icons are lucide's, and everything else is upstream's source.


Every ported file above is proved with `pnpm check:t3-parity`: the check reads each one's upstream
source, takes every `className` string literal it carries and fails when the port dropped one. The
registry is one JSON fragment per UI area under `odd/t3-parity/`, so areas that land in parallel
never overwrite each other's entries. The six fragments hold 57 entries: `sidebar.json` the
sidebar's eight, `header.json` the header's eight, `rightpanel.json` the right panel's twenty-five,
`conversation.json` the conversation's eight plus the composer's `ComposerControlsBar`,
`ComposerCommandMenu` and `ComposerPrimaryActions`, `theme.json` the theme's `useTheme.ts` and
`appearanceFonts.ts`, and `marks.json` the marks' `ProviderInstanceIcon.tsx`,
`EnvironmentMachineIcon.tsx` and `providerInstanceDisplay.ts`. The biggest of them are the sidebar's
thread row, registered at 161 literal occurrences from 117 distinct upstream ones, the
conversation's `TimelineUserMessageRow.tsx` at 100 and `MessagesTimeline.tsx` at 77.
`pnpm check:t3-parity` ends with `57 entries checked, every class literal present.`

`apps/web/src/styles.css` imports the stylesheet copy and nothing else design-related: Tailwind comes
in exactly once, through that copy. The full `index.css` needs three things this repository does not
ship, none of them fixed by editing the copy:

- **the clerk layer.** `@layer theme, base, clerk, components, utilities;` declares a layer nothing
  writes to, because Clerk is not installed. No rule is lost; the layer is simply empty.
- **the mobile view-transition rules.** They key off
  `html[data-mobile-composer-route-transition]` and `--mobile-composer-transition-duration`, which
  Aivora's renderer never sets, so the rules are inert. Nothing reads them until a mobile composer
  route transition exists.
- **`@utility` blocks that read variables t3code's runtime sets.** `--color-white` and
  `--animate-spin` come from Tailwind itself and resolve. The ones that do not are
  `--virtualized-scroll-fade-mask` (`virtualized-scroll-fade`) and `--visible-animation-state` /
  `--visible-animation-will-change` (`live-tool-shine`, `visible-animate-spin`,
  `live-activity-focus`, `live-activity-focus-counter`); t3code's `lib/visibleAnimation.ts`, itself
  copied here, sets them on the element. A utility that uses them before that helper runs
  contributes only the declarations that do not need them.


## Vendored dependency: `@pierre/words` (`apps/web/deps/`)

`apps/web/deps/pierre-words-0.2.2-t3.4-7c04b7f1.tgz` is **not** MIT t3code code. It is the
`@pierre/words` package as **t3code** ships it, a fork of `pierrecomputer/pierre` (upstream
`b049b9e`, fork source `7c04b7f185a34ab3fd80aec53e7e6b9fb780619d`, recorded in the package's own
`t3-fork.json`). It is distributed under **Apache-2.0**, not the MIT licence above.

Why it is here: Aivora's chat prose renderer is t3code's Markdown parser
(`apps/web/src/chat/markdown/wordsHast.ts`), which calls `renderToHtml` with options only this fork
has (`breaks`, `escapeHtml`, `texDelimiters`, `autolinkBoundaries`, `singleTilde`, `windowsPaths`,
`codeMeta`, `sourcePositions`, `leadingWhitespace`, `directives`). No published `@pierre/words`
release — 0.2.0, 0.2.1, 0.2.2 or 0.3.0 — carries them, so the file dependency is what keeps the
parser a copy instead of a rewrite.

The tarball is copied **byte-identically** from t3code's `apps/web/deps/` and is proved with `cmp`:

```
cmp <t3code>/apps/web/deps/pierre-words-0.2.2-t3.4-7c04b7f1.tgz \
    apps/web/deps/pierre-words-0.2.2-t3.4-7c04b7f1.tgz   # identical
```

Its Apache-2.0 terms travel inside the archive (`package/LICENSE.md`, `package/NOTICE.md`); t3code
keeps no unpacked copy beside it either, so none is unpacked here. Read them with
`tar -xzOf apps/web/deps/pierre-words-0.2.2-t3.4-7c04b7f1.tgz package/LICENSE.md` (and
`package/NOTICE.md`); this section is the reference required by Apache-2.0 §4(d). The fork is used
unmodified: Aivora imports its root entry, which initialises the package's own wasm.

---

## Registry dependency: `@pierre/theme` (`2.0.0`, Apache-2.0)

The chat code blocks are highlighted with t3code's own palettes: `pierre-dark`, and `t3-light`, which
is `pierre-light` with every syntax colour darkened until it reads (`syntaxTheme.ts`, t3code's
`readableSyntaxTheme.ts` rule). Both come from `@pierre/theme` — the package `@pierre/diffs` reads in
t3code, pinned here at the same `2.0.0` t3code resolves.

`@pierre/theme` is **Apache-2.0**, not the MIT licence above, and it is **not** vendored: it is a
published package installed from the registry into `apps/web/node_modules`, so its terms and notices
travel with it (`package/LICENSE`, `package/NOTICE.md`). Read them with:

```
node -p "require.resolve('@pierre/theme/package.json', { paths: ['apps/web'] })"
```

Its themes are VS Code / TextMate JSON, which is why no conversion sits between t3code's colours and
this renderer: `shiki` (MIT, also a registry dependency) takes them as they are.

---

## Registry dependency: `@fontsource-variable/inter` (`5.3.0`, SIL OFL-1.1)

The interface's typeface. t3code's `@theme` names `Inter Variable` in `--font-sans` after the
platform stacks, and its `apps/web/src/main.tsx` imports `@fontsource-variable/inter` so the face
exists; this renderer does the same, at the same `^5.3.0` range, which resolves to **5.3.0** here.
`apps/web/src/main.tsx` imports the package's default entry (`index.css`, the `wght` axis in normal
style — the `wght.css` file the README calls the default) **before** `./styles.css`, so the
`@font-face` rules are registered before the design layer that paints with them is parsed and the
first frame is not drawn in an OS fallback.

The package is **SIL OFL-1.1**, not the MIT licence above, and it is **not** vendored: it is a
published package installed from the registry into `apps/web/node_modules`, so its terms and notices
travel with it (`package/LICENSE`, `package/README.md`, and the font binaries under
`package/files/`). Read them with:

```
node -p "require.resolve('@fontsource-variable/inter/package.json', { paths: ['apps/web'] })"
```

The font data is the Inter Project Authors' (rsms/inter); Fontsource only packages it. No file from
this package is copied into the repository, so nothing here carries its bytes.

---

### The update button (`apps/web/src/updates/`, `apps/desktop/src/`)

| Path here | Upstream path | Kind |
| --- | --- | --- |
| `apps/web/src/updates/update-button.tsx` | `apps/web/src/components/sidebar/SidebarUpdatePill.tsx` | ported: the button's measures, colours by state and the notes that open on hover; provider and server updates, the manual update notice, the architecture warning, the toasts and the latched check animation dropped; the popover is this repository's `HoverCard` |
| `apps/web/src/updates/update-icon.tsx` | `apps/web/src/components/sidebar/DesktopUpdateStatusIcon.tsx` | ported: the "everything" icon and the check animation callbacks dropped |
| `apps/web/src/updates/update-notes.tsx` | `apps/web/src/components/sidebar/SidebarUpdateReleaseNotes.tsx` | ported: one version instead of several; intro, footer, statistics and highlights dropped |
| `apps/web/src/updates/update-model.ts` | `apps/web/src/components/desktopUpdate.logic.ts` | ported: the action, tooltip and title of each state, in Spanish; channels, architectures and the "did not apply" case dropped |
| `apps/web/src/updates/version-section.tsx` | `apps/web/src/components/settings/SettingsPanels.tsx` (`AboutVersionSection`), `AboutVersionTitle.tsx` | ported: the version row and its button; the update track dropped |
| `apps/desktop/src/app-updates.ts` | `apps/desktop/src/updates/DesktopUpdates.ts`, `updateMachine.ts` | ported without `effect`: the states, the timings and the check before each download; channels and macOS/Linux dropped, and the installer starts from Electron's `quit` event |
| `apps/desktop/src/release-notes.ts` | `apps/desktop/src/updates/releaseNotes.ts` | ported: one release, its items in the order they were written |

## Registry dependencies: `@dnd-kit/*` (`6.3.1`, `9.0.0`, `10.0.0`, `3.2.2`, MIT)

The drag machinery behind the rail's threads, the panel's tabs and the card's blocks. t3code does
not write a drag of its own: its `Sidebar.tsx`, `RightPanelTabs.tsx` and `ThreadDetailsBlocks.tsx`
import `@dnd-kit/core` (`DndContext`, the sensors, the collision detection, the modifiers),
`@dnd-kit/sortable` (`SortableContext`, `useSortable`, `arrayMove`, the sorting strategies,
`sortableKeyboardCoordinates`) and `@dnd-kit/utilities` (`CSS.Translate`), and this renderer imports
the same four packages at the same ranges, which resolve here to:

| Package | Range (upstream's) | Resolved here | Used by |
| --- | --- | --- | --- |
| `@dnd-kit/core` | `^6.3.1` | **6.3.1** | `t3ui/sidebar/Sidebar.tsx`, `t3ui/rightpanel/RightPanelTabs.tsx`, `t3ui/rightpanel/ThreadDetailsBlocks.tsx` |
| `@dnd-kit/modifiers` | `^9.0.0` | **9.0.0** | the same three: vertical, horizontal, first-scrollable-ancestor |
| `@dnd-kit/sortable` | `^10.0.0` | **10.0.0** | the same three, plus `t3ui/rightpanel/threadDetailsItems.ts` (`arrayMove`) |
| `@dnd-kit/utilities` | `^3.2.2` | **3.2.2** | the rail's rows and markers, the panel's tabs (`CSS.Translate.toString`) |

All four are **MIT** (Copyright © 2021 Claudéric Demers), the same licence as the copy above, and
they are **not** vendored: they are published packages installed from the registry into
`apps/web/node_modules`, so their terms travel with them (`package/LICENSE`, `package/README.md`).
Read them with:

```
node -p "require.resolve('@dnd-kit/core/package.json', { paths: ['apps/web'] })"
```

No file from these packages is copied into the repository, so nothing here carries their bytes. The
upstream *use* of them is what was ported, and each port's header names where it was reduced —
`apps/web/src/t3ui/sidebar/Sidebar.tsx` for the rail (no `Sidebar.pointer.ts`, no `Sidebar.drag.ts`
projection), `apps/web/src/t3ui/rightpanel/ThreadDetailsBlocks.tsx` for the card's grip.
