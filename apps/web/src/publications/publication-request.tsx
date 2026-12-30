import { CLIENT_LIMITS, type Publication, type PublicationRequest } from "@aivora/contracts"
import { type JSX, useState } from "react"

import { browserRequestText } from "@/chat/browser-request"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"

function requestText(
  { need }: PublicationRequest,
  network: Publication["network"],
): { readonly title: string; readonly detail: string } {
  switch (need) {
    case "sign_in":
    case "captcha":
      return {
        title: browserRequestText({ need, network }).title,
        detail:
          "Hazlo en el navegador de abajo. El agente no ve esa página y la publicación sigue sola en cuanto termines.",
      }
    case "choose_page":
      return {
        title: "Elige la página de este cliente",
        detail:
          "Ábrela con el selector de Meta, en el navegador de abajo, y pulsa «Usar esta página». Aivora la recordará.",
      }
    case "read_page":
      return { title: "Leyendo la página…", detail: "Aivora comprueba qué página tienes abierta." }
    case "confirm_page":
      return {
        title: "¿Es esta la página del cliente?",
        detail:
          "Comprueba el nombre, tal como aparece en Meta. Si no es esta, elige otra en el navegador y pulsa «Leer otra vez».",
      }
  }
}

export interface PublicationRequestViewProps {
  readonly request: PublicationRequest
  readonly network: Publication["network"]
  readonly remote: boolean
  readonly onUsePage: (name?: string) => void
}

export function PublicationRequestView({
  request,
  network,
  remote,
  onUsePage,
}: PublicationRequestViewProps): JSX.Element {
  const { need, problem, pageName, sharedWith } = request
  const [name, setName] = useState(pageName ?? "")
  const { title, detail } = requestText(request, network)
  return (
    <section
      aria-label="Petición de la publicación"
      className="flex shrink-0 flex-col gap-3 border-line-subtle border-b px-4 py-3"
      data-slot-name="publication-request"
    >
      <div role="status" className="flex flex-col gap-1">
        <p className="m-0 font-medium text-foreground text-sm">{title}</p>
        <p className="m-0 text-(--ink-200) text-xs">
          {remote
            ? "Hazlo en la PC donde corre Aivora. La publicación sigue sola en cuanto termines."
            : detail}
        </p>
      </div>
      {problem === undefined ? null : (
        <p role="alert" className="m-0 text-danger text-sm">
          {problem}
        </p>
      )}
      {sharedWith === undefined ? null : (
        <p className="m-0 text-[#FBBF24] text-xs">
          {`Esta página ya está vinculada a: ${sharedWith.join(", ")}. Puedes usarla también aquí.`}
        </p>
      )}
      {need === "choose_page" && !remote ? (
        <Button size="sm" className="self-start" onClick={() => onUsePage()}>
          Usar esta página
        </Button>
      ) : null}
      {need === "confirm_page" && !remote ? (
        <form
          className="flex flex-col gap-2"
          onSubmit={(event) => {
            event.preventDefault()
            if (name.trim() !== "") onUsePage(name)
          }}
        >
          <Input
            aria-label="Nombre de la página"
            placeholder="Nombre de la página"
            value={name}
            maxLength={CLIENT_LIMITS.accountLength}
            onChange={(event) => setName(event.target.value)}
          />
          <div className="flex gap-2">
            <Button type="submit" size="sm" disabled={name.trim() === ""}>
              Guardar y seguir
            </Button>
            <Button type="button" variant="outline" size="sm" onClick={() => onUsePage()}>
              Leer otra vez
            </Button>
          </div>
        </form>
      ) : null}
    </section>
  )
}
