import { md, page } from "./common";

/** `show page notes.md`: a markdown file as a page, with the viewer's own styles. */
export function isMarkdown(path: string): boolean {
  return /\.(md|markdown)$/i.test(path);
}

/** The first `# ` heading, so a page made from markdown is named like the document. */
export function markdownTitle(text: string): string | undefined {
  return /^# +(.+?) *#*$/m.exec(text)?.[1];
}

const CSS = `
body { max-width: 880px; margin: 0 auto; }
h1 { margin-bottom: 12px; }
h2 { font-size: 18px; margin: 24px 0 6px; }
h3 { font-size: 16px; margin: 18px 0 4px; }
a { color: var(--accent); }
li { margin: 3px 0; }
li > input[type=checkbox] { margin: 0 6px 0 0; vertical-align: -1px; }
pre { background: var(--card); border: 1px solid var(--line); border-radius: 6px; padding: 10px 12px; overflow: auto; }
:not(pre) > code { background: var(--card); border: 1px solid var(--line); border-radius: 4px; padding: 0 4px; }
table { border-collapse: collapse; margin: 8px 0; }
th, td { border: 1px solid var(--line); padding: 4px 10px; text-align: left; vertical-align: top; }
th { background: var(--card); }
blockquote { margin: 8px 0; padding: 2px 14px; border-left: 3px solid var(--line); color: var(--muted); }
img { max-width: 100%; }
`;

export function renderMarkdown(text: string, title: string): string {
  return page({ title, body: md(text), css: CSS });
}
