import { spawn, spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { ValidationError } from "../../utils/errors.js";

export type PdfBrowserKind = "chromium" | "wkhtmltopdf";

export interface PdfBrowser {
  command: string;
  kind: PdfBrowserKind;
}

const BROWSER_CANDIDATES: Array<{ command: string; kind: PdfBrowserKind }> = [
  { command: "chromium", kind: "chromium" },
  { command: "chromium-browser", kind: "chromium" },
  { command: "google-chrome", kind: "chromium" },
  { command: "google-chrome-stable", kind: "chromium" },
  { command: "chrome", kind: "chromium" },
  { command: "msedge", kind: "chromium" },
  { command: "wkhtmltopdf", kind: "wkhtmltopdf" },
];

export function buildChromiumPdfArgs(
  htmlPath: string,
  outputPath: string,
): string[] {
  return [
    "--headless",
    "--disable-gpu",
    "--no-sandbox",
    "--no-pdf-header-footer",
    `--print-to-pdf=${outputPath}`,
    pathToFileURL(htmlPath).href,
  ];
}

export function buildWkhtmltopdfArgs(
  htmlPath: string,
  outputPath: string,
): string[] {
  return ["--quiet", htmlPath, outputPath];
}

function commandAvailable(command: string): boolean {
  const result = spawnSync(command, ["--version"], { stdio: "ignore" });
  return !result.error && result.status === 0;
}

export function findPdfBrowser(): PdfBrowser | null {
  const envCommand =
    process.env.OPENROUTER_PDF_BROWSER ?? process.env.CHROME_PATH;
  if (envCommand) {
    const kind = /wkhtmltopdf/i.test(envCommand) ? "wkhtmltopdf" : "chromium";
    return { command: envCommand, kind };
  }
  for (const candidate of BROWSER_CANDIDATES) {
    if (commandAvailable(candidate.command)) {
      return candidate;
    }
  }
  return null;
}

function runCommand(command: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: "ignore" });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(`${command} exited with code ${code ?? "unknown"}`));
      }
    });
  });
}

export async function writePdfFromHtml(
  html: string,
  outputPath: string,
  options: { browser?: PdfBrowser } = {},
): Promise<void> {
  const browser = options.browser ?? findPdfBrowser();
  if (!browser) {
    throw new ValidationError(
      "No PDF browser found. Install Chromium/Chrome or wkhtmltopdf, set CHROME_PATH or OPENROUTER_PDF_BROWSER, or use --format html.",
    );
  }

  await mkdir(dirname(outputPath), { recursive: true });
  const tempDir = await mkdtemp(join(tmpdir(), "openrouter-analytics-pdf-"));
  const htmlPath = join(tempDir, "report.html");
  try {
    await writeFile(htmlPath, html, "utf-8");
    const args =
      browser.kind === "wkhtmltopdf"
        ? buildWkhtmltopdfArgs(htmlPath, outputPath)
        : buildChromiumPdfArgs(htmlPath, outputPath);
    try {
      await runCommand(browser.command, args);
    } catch (error) {
      throw new ValidationError(
        `Failed to generate PDF using ${browser.command}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    try {
      const pdf = await readFile(outputPath);
      if (pdf.length === 0) {
        throw new Error("generated file is empty");
      }
    } catch (error) {
      throw new ValidationError(
        `PDF generation did not produce a readable file at ${outputPath}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
}
