import type { JSX } from "react"

import { VersionSection } from "../../updates/version-section"
import { type ClientOrder, preferences, usePreferences } from "../preferences"
import { BackgroundSection } from "./background-section"
import { NotificationsSection } from "./notifications-pane"
import {
  SettingsCard,
  type SettingsOption,
  SettingsRow,
  SettingsSection,
  SettingsSelect,
  SettingsSwitch,
} from "./settings-section"

export const CLIENT_ORDERS: readonly SettingsOption<ClientOrder>[] = [
  { value: "recent", label: "Último mensaje" },
  { value: "name", label: "Nombre" },
]

type ToggleKey = "groupByClient" | "workingSection" | "confirmArchive" | "confirmDelete"

function ToggleRow({
  title,
  desc,
  first = false,
  name,
}: {
  readonly title: string
  readonly desc: string
  readonly first?: boolean
  readonly name: ToggleKey
}): JSX.Element {
  const current = usePreferences()
  return (
    <SettingsRow title={title} desc={desc} first={first}>
      <SettingsSwitch
        label={title}
        checked={current[name]}
        onCheckedChange={(checked) => preferences.set({ [name]: checked })}
      />
    </SettingsRow>
  )
}

export function GeneralPane(): JSX.Element {
  const { clientOrder } = usePreferences()
  return (
    <>
      <NotificationsSection />
      <SettingsSection title="Barra lateral">
        <SettingsCard>
          <ToggleRow
            title="Agrupar por cliente"
            desc="Muestra las conversaciones dentro de cada cliente."
            name="groupByClient"
            first
          />
          <SettingsRow
            title="Orden de clientes"
            desc="Cómo se ordenan los clientes en la barra lateral."
            first={false}
          >
            <SettingsSelect
              label="Orden de clientes"
              value={clientOrder}
              options={CLIENT_ORDERS}
              onChange={(value) => preferences.set({ clientOrder: value })}
            />
          </SettingsRow>
          <ToggleRow
            title="Sección “Trabajando”"
            desc="Agrupa arriba las conversaciones con un agente activo."
            name="workingSection"
          />
        </SettingsCard>
      </SettingsSection>
      <SettingsSection title="Confirmaciones">
        <SettingsCard>
          <ToggleRow
            title="Confirmar al archivar"
            desc="Pide un segundo clic antes de archivar una conversación."
            name="confirmArchive"
            first
          />
          <ToggleRow
            title="Confirmar al eliminar"
            desc="Pregunta antes de borrar una conversación y su historial."
            name="confirmDelete"
          />
        </SettingsCard>
      </SettingsSection>
      <BackgroundSection />
      <VersionSection />
    </>
  )
}
