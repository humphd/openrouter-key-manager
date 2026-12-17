import { describe, expect, test } from "vitest";
import { buildChromiumPdfArgs, buildWkhtmltopdfArgs } from "./pdf.js";

describe("PDF command builders", () => {
  test("builds headless Chromium arguments with file URL", () => {
    const args = buildChromiumPdfArgs("/tmp/report.html", "/tmp/report.pdf");
    expect(args).toContain("--headless");
    expect(args).toContain("--print-to-pdf=/tmp/report.pdf");
    expect(args.at(-1)).toBe("file:///tmp/report.html");
  });

  test("builds wkhtmltopdf arguments", () => {
    expect(buildWkhtmltopdfArgs("/tmp/report.html", "/tmp/report.pdf")).toEqual(
      ["--quiet", "/tmp/report.html", "/tmp/report.pdf"],
    );
  });
});
