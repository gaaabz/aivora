import type { UserInputRequestItem, UserQuestion } from "@aivora/contracts"

export const ASKQ: readonly UserQuestion[] = [
  {
    id: "tono",
    header: "Tono",
    question: "¿Qué tono quieres para la campaña de Navidad?",
    options: [
      { label: "Cálido y familiar", description: "Cercano, habla de compartir en casa" },
      { label: "Festivo y divertido", description: "Juegos de palabras y más energía" },
      { label: "Elegante y sobrio", description: "Pocas palabras, foco en el producto" },
    ],
  },
  {
    id: "redes",
    header: "Redes",
    question: "¿En qué redes publicamos?",
    multiSelect: true,
    required: true,
    options: [
      { label: "Instagram", description: "Posts, carrusel y stories" },
      { label: "Facebook", description: "Post con enlace a la tienda" },
      { label: "TikTok", description: "Guion para un video corto" },
    ],
  },
]

export const ASK_REQUEST: UserInputRequestItem = {
  id: "ask-request-item",
  runId: "ask-run",
  ordinal: 0,
  status: "pending",
  startedAt: null,
  completedAt: null,
  updatedAt: "2026-12-05T00:00:00.000Z",
  type: "user_input_request",
  requestId: "ask-request",
  questions: ASKQ,
}
