import type { JSX } from "react"

import { currentPlatform } from "@/chat/dispatch-mode"

import { shortcutGroups } from "../shortcuts"
import { SettingsCard, SettingsSection } from "./settings-section"

export function KeysPane(): JSX.Element {
  return (
    <>
      {shortcutGroups(currentPlatform()).map(({ title, shortcuts }) => (
        <SettingsSection key={title} title={title}>
          <SettingsCard>
            <dl className="m-0 divide-y divide-white/6">
              {shortcuts.map(({ label, keys }) => (
                <div key={label} className="flex items-center gap-4 px-4 py-3">
                  <dt className="flex-1 text-[#EDEDEF]">{label}</dt>
                  <dd className="m-0 flex gap-1">
                    {keys.map((key) => (
                      <kbd
                        key={key}
                        className="rounded-sm border border-line-2 bg-surface-control px-2 py-1 font-mono text-xs text-(--ink-200)"
                      >
                        {key}
                      </kbd>
                    ))}
                  </dd>
                </div>
              ))}
            </dl>
          </SettingsCard>
        </SettingsSection>
      ))}
    </>
  )
}
