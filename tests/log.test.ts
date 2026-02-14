import { describe, test, expect } from "bun:test"
import { shortenPath, summarizeBash } from "../src/log"

describe("shortenPath", () => {
  test("strips cwd prefix", () => {
    const full = process.cwd() + "/foo.ts"
    expect(shortenPath(full)).toBe("foo.ts")
  })

  test("strips ./ prefix", () => {
    expect(shortenPath("./bar.ts")).toBe("bar.ts")
  })

  test("leaves absolute paths unchanged", () => {
    expect(shortenPath("/other/abs/path")).toBe("/other/abs/path")
  })

  test("leaves bare filename unchanged", () => {
    expect(shortenPath("file.ts")).toBe("file.ts")
  })
})

describe("summarizeBash", () => {
  test("short command unchanged", () => {
    expect(summarizeBash("git status")).toBe("git status")
  })

  test("trims whitespace", () => {
    expect(summarizeBash("  git status  ")).toBe("git status")
  })

  test("truncates long commands at 120 chars", () => {
    const long = "x".repeat(200)
    const result = summarizeBash(long)
    expect(result.length).toBe(123) // 120 + "..."
    expect(result.endsWith("...")).toBe(true)
  })

  test("exactly 120 chars not truncated", () => {
    const exact = "x".repeat(120)
    expect(summarizeBash(exact)).toBe(exact)
  })
})
