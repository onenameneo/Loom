/**
 * Split Markdown at top-level blank lines while respecting fenced code.
 * Completed blocks keep their own React keys during streaming, so only the
 * unfinished tail needs to be parsed again.
 */
export function splitMarkdownBlocks(markdown: string): string[] {
  if (!markdown) return [];
  const blocks: string[] = [];
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  let current: string[] = [];
  let activeFence: { char: "`" | "~"; length: number } | null = null;

  const flush = () => {
    if (current.length === 0) return;
    const block = current.join("\n").trim();
    if (block) blocks.push(block);
    current = [];
  };

  for (const line of lines) {
    if (!activeFence && !line.trim()) {
      flush();
      continue;
    }
    current.push(line);
    if (!activeFence) {
      const open = /^\s{0,3}(`{3,}|~{3,})([^`]*)$/.exec(line);
      if (open && (open[1]![0] === "~" || !open[2]!.includes("`"))) {
        activeFence = { char: open[1]![0] as "`" | "~", length: open[1]!.length };
      }
    } else {
      const close = /^\s{0,3}(`{3,}|~{3,})\s*$/.exec(line);
      if (close && close[1]![0] === activeFence.char && close[1]!.length >= activeFence.length) {
        activeFence = null;
      }
    }
  }
  flush();
  return blocks;
}

/**
 * Returns true if the Markdown block ends inside an unclosed fenced code block.
 */
export function hasUnclosedCodeFence(block: string): boolean {
  if (!block) return false;
  const lines = block.replace(/\r\n?/g, "\n").split("\n");
  let activeFence: { char: "`" | "~"; length: number } | null = null;
  for (const line of lines) {
    if (!activeFence) {
      const open = /^\s{0,3}(`{3,}|~{3,})([^`]*)$/.exec(line);
      if (open && (open[1]![0] === "~" || !open[2]!.includes("`"))) {
        activeFence = { char: open[1]![0] as "`" | "~", length: open[1]!.length };
      }
    } else {
      const close = /^\s{0,3}(`{3,}|~{3,})\s*$/.exec(line);
      if (close && close[1]![0] === activeFence.char && close[1]!.length >= activeFence.length) {
        activeFence = null;
      }
    }
  }
  return activeFence !== null;
}
