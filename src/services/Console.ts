import { Layer, ServiceMap } from "effect"
import { c } from "../log"

export class Console extends ServiceMap.Service<
  Console,
  {
    readonly log: (msg: string, coloredMsg?: string) => void
    readonly print: (...args: string[]) => void
    readonly error: (...args: string[]) => void
  }
>()("Console") {}

function ts(): string {
  return new Date().toLocaleTimeString("en-GB", { hour12: false })
}

export const ConsoleLive = Layer.succeed(Console)({
  log: (msg, coloredMsg?) => {
    console.log(`${c.dim(`[${ts()}]`)} ${coloredMsg ?? msg}`)
  },
  print: (...args) => {
    console.log(...args)
  },
  error: (...args) => {
    console.error(...args)
  },
})
