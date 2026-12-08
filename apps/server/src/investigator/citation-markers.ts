/**
 * Model-private citation markers (OpenAI style, e.g. `\uE200cite\uE202turn3search0\uE201`) must
 * never reach a reader. The private-use wrappers often render invisibly, leaving `citeturn3`.
 * Rule: drop every private-use character (U+E000–U+F8FF), then drop `cite` followed by one or
 * more `turn<N>[search|view|fetch|news|image][<N>]` tokens, with any spaces/tabs before it.
 * A plain word `cite` in prose is untouched because it is never followed by `turn<digit>`.
 */
const PRIVATE_USE = /[\uE000-\uF8FF]/g;
const CITATION_MARKER = /[ \t]*cite(?:turn\d+(?:search|view|fetch|news|image)?\d*)+/g;
/** A buffer tail that may still grow into a marker: spaces then a prefix of `cite…`. */
const POSSIBLE_MARKER_TAIL = /[ \t]*(?:c|ci|cit|cite[a-z0-9]*)?$/;

/** A visual placeholder wrapped as a markdown link (`[{{visual:a}}]({{visual:a}})`) renders broken. */
const LINKED_VISUAL =
  /\[\s*(\{\{visual:[A-Za-z0-9_-]+\}\})\s*\]\(\s*\{\{visual:[A-Za-z0-9_-]+\}\}\s*\)/g;

export function stripModelCitationMarkers(text: string): string {
  return text.replace(PRIVATE_USE, "").replace(CITATION_MARKER, "").replace(LINKED_VISUAL, "$1");
}

/** Strips markers from streamed deltas, holding back a short tail that a later chunk may complete. */
export class CitationMarkerStreamFilter {
  private pending = "";

  /** Returns the text safe to emit now (may be empty). */
  public push(delta: string): string {
    // Hold a trailing (possibly complete) marker too: a later chunk may extend it with more tokens.
    const text = (this.pending + delta).replace(PRIVATE_USE, "");
    const tail = POSSIBLE_MARKER_TAIL.exec(text);
    const cut = tail === null ? text.length : tail.index;
    this.pending = text.slice(cut);
    return stripModelCitationMarkers(text.slice(0, cut));
  }

  /** Returns whatever is still held; call when the text stream ends or is interrupted. */
  public flush(): string {
    const rest = stripModelCitationMarkers(this.pending);
    this.pending = "";
    return rest;
  }
}
