import { type JSX, useState } from "react"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog"
import { SettingsBody } from "@/settings/settings-dialog"
import type { SettingsPaneId } from "@/settings/settings-nav"

export function VideoSettingsButton(): JSX.Element {
  const [pane, setPane] = useState<SettingsPaneId>("video")
  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button type="button" variant="outline" size="sm" className="self-start">
          Abrir Ajustes › Vídeo e imágenes
        </Button>
      </DialogTrigger>
      <DialogContent
        showCloseButton={false}
        className="flex h-[min(760px,88vh)] w-[min(1280px,94vw)] max-w-none gap-0 overflow-hidden rounded-2xl border-white/8 bg-[#0F0F11] p-0 sm:max-w-none"
      >
        <DialogTitle className="sr-only">Ajustes</DialogTitle>
        <DialogDescription className="sr-only">Vídeo e imágenes</DialogDescription>
        <SettingsBody pane={pane} onPaneChange={setPane} />
      </DialogContent>
    </Dialog>
  )
}
