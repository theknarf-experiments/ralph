import { Data } from "effect"

export class RunNotFound extends Data.TaggedError("RunNotFound")<{
  readonly name?: string
}> {}

export class AmbiguousName extends Data.TaggedError("AmbiguousName")<{
  readonly name: string
  readonly matches: string[]
}> {}

export class InvalidPrompt extends Data.TaggedError("InvalidPrompt")<{
  readonly reason: string
}> {}

export class ProcessNotRecorded extends Data.TaggedError("ProcessNotRecorded")<{
  readonly name: string
}> {}

export class TmuxPaneGone extends Data.TaggedError("TmuxPaneGone")<{
  readonly target: string
  readonly cmd: string
}> {}
