import { describe, it, expect, vi, afterEach } from "vitest"
import { activateTitleLink, findLinks } from "./links"

const hrefs = (text: string) => findLinks(text).map((link) => link.href)
const texts = (text: string) => findLinks(text).map((link) => link.text)

describe("findLinks", () => {
  it("finds a scheme URL and reports where it sits", () => {
    expect(findLinks("see https://example.com now")).toEqual([
      {
        from: 4,
        to: 23,
        text: "https://example.com",
        href: "https://example.com",
      },
    ])
  })

  it("promotes a bare www. host to https without changing the text", () => {
    // The text is what stays on screen; only the target is rewritten.
    expect(findLinks("www.example.com")).toEqual([
      {
        from: 0,
        to: 15,
        text: "www.example.com",
        href: "https://www.example.com",
      },
    ])
  })

  it("ignores things that merely look like hosts", () => {
    // Every one of these would steal a Cmd+click from row selection, which is
    // why bare domains are not matched at all.
    expect(hrefs("e.g. node.js v1.2 and Fig.3 in README.md")).toEqual([])
  })

  it("never matches a scheme that could execute", () => {
    expect(hrefs("javascript:alert(1) data:text/html,x vbscript:x")).toEqual([])
  })

  it("leaves the sentence's punctuation out of the URL", () => {
    expect(texts("go to https://example.com/a.")).toEqual([
      "https://example.com/a",
    ])
    expect(texts("(see https://example.com/a), then")).toEqual([
      "https://example.com/a",
    ])
  })

  it("keeps a closing paren the URL itself opened", () => {
    // Wikipedia's disambiguating suffix — dropping this one breaks the link.
    expect(texts("https://en.wikipedia.org/wiki/Fool_(card)")).toEqual([
      "https://en.wikipedia.org/wiki/Fool_(card)",
    ])
  })

  it("finds several, in order, without overlapping", () => {
    expect(hrefs("a http://one.test b www.two.test c")).toEqual([
      "http://one.test",
      "https://www.two.test",
    ])
  })

  it("is not left stateful by a previous call", () => {
    // The module regex is global and matchAll copies lastIndex with it, so a
    // missing reset silently skips the first match of every other call.
    expect(hrefs("https://a.test")).toEqual(["https://a.test"])
    expect(hrefs("https://a.test")).toEqual(["https://a.test"])
  })
})

describe("activateTitleLink", () => {
  const open = vi.spyOn(window, "open").mockImplementation(() => null)
  afterEach(() => open.mockClear())

  function clickOn(html: string, modifier: boolean) {
    const host = document.createElement("div")
    host.innerHTML = html
    const event = {
      target: host.firstElementChild,
      metaKey: modifier,
      ctrlKey: false,
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
    }
    return { opened: activateTitleLink(event), event }
  }

  const ANCHOR = '<a data-title-link href="https://example.com">x</a>'

  it("opens in a new tab on Cmd, and stops the row selecting too", () => {
    const { opened, event } = clickOn(ANCHOR, true)

    expect(opened).toBe(true)
    expect(open).toHaveBeenCalledWith(
      "https://example.com",
      "_blank",
      "noopener,noreferrer",
    )
    expect(event.stopPropagation).toHaveBeenCalled()
  })

  it("cancels a bare click but lets it through to the row", () => {
    // Both halves. Not cancelling navigates the whole SPA away from itself;
    // stopping propagation would break selecting a row by clicking its title.
    const { opened, event } = clickOn(ANCHOR, false)

    expect(opened).toBe(false)
    expect(open).not.toHaveBeenCalled()
    expect(event.preventDefault).toHaveBeenCalled()
    expect(event.stopPropagation).not.toHaveBeenCalled()
  })

  it("ignores a click on ordinary title text", () => {
    const { opened, event } = clickOn("<span>plain</span>", true)

    expect(opened).toBe(false)
    expect(open).not.toHaveBeenCalled()
    expect(event.preventDefault).not.toHaveBeenCalled()
  })

  it("ignores an anchor that is not one of ours", () => {
    const { opened } = clickOn('<a href="https://example.com">x</a>', true)

    expect(opened).toBe(false)
    expect(open).not.toHaveBeenCalled()
  })
})
