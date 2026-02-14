import { describe, test, expect } from "bun:test"
import { generateName } from "../src/names"

describe("generateName", () => {
  test("id 1 returns first adjective + first noun", () => {
    expect(generateName(1)).toBe("bold_badger")
  })

  test("id 50 wraps to last adjective + first noun", () => {
    expect(generateName(50)).toBe("witty_badger")
  })

  test("id 51 wraps to first adjective + second noun", () => {
    expect(generateName(51)).toBe("bold_bear")
  })

  test("deterministic — same id always returns same name", () => {
    const name = generateName(7)
    expect(generateName(7)).toBe(name)
    expect(generateName(7)).toBe(name)
  })

  test("different ids return different names", () => {
    const names = new Set([1, 2, 3, 10, 50, 51].map(generateName))
    expect(names.size).toBe(6)
  })
})
