import { describe, test, expect } from "bun:test"
import { extractTestSummary, extractBuildResult } from "../src/commands/run"

describe("extractTestSummary", () => {
  test("all passed", () => {
    expect(extractTestSummary("test result: ok. 42 passed; 0 failed"))
      .toBe("42 passed")
  })

  test("some failed (full format)", () => {
    expect(extractTestSummary("test result: FAILED. 10 passed; 2 failed"))
      .toBe("10 passed, 2 failed")
  })

  test("some failed (short format)", () => {
    expect(extractTestSummary("38 passed; 3 failed"))
      .toBe("38 passed, 3 failed")
  })

  test("unrelated text", () => {
    expect(extractTestSummary("everything is fine")).toBeNull()
  })

  test("empty string", () => {
    expect(extractTestSummary("")).toBeNull()
  })
})

describe("extractBuildResult", () => {
  test("successful build with timing", () => {
    expect(extractBuildResult("Finished dev profile in 2.3s"))
      .toBe("ok (2.3s)")
  })

  test("successful build (Finished only)", () => {
    expect(extractBuildResult("Finished"))
      .toBe("ok")
  })

  test("single error", () => {
    expect(extractBuildResult("error[E0308]: mismatched types"))
      .toBe("FAILED (1 error)")
  })

  test("multiple errors", () => {
    expect(extractBuildResult(
      "error[E0308]: mismatched types\nerror[E0277]: trait bound not satisfied"
    )).toBe("FAILED (2 errors)")
  })

  test("unrelated text", () => {
    expect(extractBuildResult("compiling something")).toBeNull()
  })

  test("empty string", () => {
    expect(extractBuildResult("")).toBeNull()
  })
})
