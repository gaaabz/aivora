import type { Client } from "@aivora/contracts"

import type { Conversation, ConversationGroup } from "../src/sidebar/conversation"

const GD = { name: "Gota Dulce", initials: "GD", color: "#4ADE80" }
const CA = { name: "Café Andino (prueba QA)", initials: "CA", color: "#60A5FA" }
const MP = { name: "Monte Pardo", initials: "MP", color: "#FBBF24" }

export const CLIENTS: readonly Client[] = [
  { id: "gd", ...GD, brandNotes: "" },
  { id: "ca", ...CA, brandNotes: "" },
  { id: "mp", ...MP, brandNotes: "" },
]

export const GROUPS: readonly ConversationGroup[] = [
  {
    id: "gd",
    client: GD,
    conversations: [
      {
        id: "t1",
        title: "Piezas de lanzamiento del curso",
        status: "working",
        time: "ahora",
        providers: ["claude"],
      },
      {
        id: "t8",
        title: "Copys del webinar de React",
        status: "done",
        time: "2h",
        providers: ["claude"],
      },
      {
        id: "t9",
        title: "Copys para las fotos del meetup",
        status: "waiting",
        time: "5h",
        providers: ["claude"],
      },
    ],
  },
  {
    id: "ca",
    client: CA,
    conversations: [
      {
        id: "t4",
        title: "Calendario de diciembre",
        status: "done",
        time: "1d",
        providers: ["claude"],
      },
      {
        id: "t5",
        title: "Copys para campaña de Navidad",
        status: "input",
        time: "3d",
        providers: ["claude"],
      },
    ],
  },
  {
    id: "mp",
    client: MP,
    conversations: [
      {
        id: "t6",
        title: "Brief de marca personal",
        status: "waiting",
        time: "2d",
        providers: ["claude"],
      },
    ],
  },
]

export const CONVERSATIONS: readonly Conversation[] = GROUPS.flatMap(
  ({ conversations }) => conversations,
)
