import type { JSX } from "react"

import { Button } from "@/components/ui/button"
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip"

import { SettingsCard, SettingsRow, SettingsSection } from "../settings/panes/settings-section"
import { InstallUpdateDialog } from "./install-update-dialog"
import { updateButtonLabel, updateTooltip, versionDescription } from "./update-model"
import { useAppUpdate } from "./use-app-update"

function VersionTitle({ version }: { readonly version: string }): JSX.Element {
  return (
    <span className="inline-flex items-baseline gap-2">
      <span>Versión</span>
      <code className="text-[11px] font-medium">
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              aria-label={`Copiar la versión ${version}`}
              className="cursor-pointer rounded-sm text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
              onClick={() => void navigator.clipboard.writeText(version).catch(() => undefined)}
            >
              {version}
            </button>
          </TooltipTrigger>
          <TooltipContent>Copiar versión</TooltipContent>
        </Tooltip>
      </code>
    </span>
  )
}

export function VersionSection(): JSX.Element | null {
  const update = useAppUpdate()
  const { state, action, press } = update
  if (state === null) return null
  const failed = state.status === "error" || (state.status === "available" && state.message)
  return (
    <TooltipProvider>
      <SettingsSection title="Aplicación">
        <SettingsCard>
          <SettingsRow
            title={<VersionTitle version={state.currentVersion} />}
            desc={versionDescription(state)}
            first
          >
            <Tooltip>
              <TooltipTrigger asChild>
                <Button size="sm" variant="outline" disabled={action === null} onClick={press}>
                  {updateButtonLabel(state)}
                </Button>
              </TooltipTrigger>
              <TooltipContent>{updateTooltip(state)}</TooltipContent>
            </Tooltip>
          </SettingsRow>
        </SettingsCard>
        {failed ? (
          <p role="alert" className="m-0 text-sm text-[#FCA5A5]">
            {state.message}
          </p>
        ) : null}
        <InstallUpdateDialog update={update} />
      </SettingsSection>
    </TooltipProvider>
  )
}
