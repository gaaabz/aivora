import type { JSX } from "react"

import { type NotificationMode, preferences, usePreferences } from "../preferences"
import {
  SettingsCard,
  type SettingsOption,
  SettingsRow,
  SettingsSection,
  SettingsSelect,
  SettingsSwitch,
} from "./settings-section"

export const NOTIFICATION_MODES: readonly SettingsOption<NotificationMode>[] = [
  { value: "both", label: "Aviso y sonido" },
  { value: "system", label: "Solo aviso" },
  { value: "sound", label: "Solo sonido" },
  { value: "off", label: "Ninguno" },
]

export function NotificationsSection(): JSX.Element {
  const { notifications, inAppNotices } = usePreferences()
  return (
    <SettingsSection title="Notificaciones">
      <SettingsCard>
        <SettingsRow
          title="Avisos de conversaciones"
          desc="Alerta del sistema cuando un agente termina, falla o necesita tu respuesta."
          first
        >
          <SettingsSelect
            label="Avisos de conversaciones"
            value={notifications}
            options={NOTIFICATION_MODES}
            onChange={(value) => preferences.set({ notifications: value })}
          />
        </SettingsRow>
        <SettingsRow
          title="Notificaciones en la app"
          desc="Muestra un aviso cuando otra conversación termina mientras usas Aivora."
          first={false}
        >
          <SettingsSwitch
            label="Notificaciones en la app"
            checked={inAppNotices}
            onCheckedChange={(checked) => preferences.set({ inAppNotices: checked })}
          />
        </SettingsRow>
      </SettingsCard>
    </SettingsSection>
  )
}
