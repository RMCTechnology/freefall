import { appendFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import type { Exporter, ExportBatch } from "./types.ts";

/** Appends one JSON document per flush (JSON Lines) to a local file. */
export class JsonFileExporter implements Exporter {
  readonly name = "json-file";
  constructor(private readonly path: string) {}

  async export(batch: ExportBatch): Promise<void> {
    await mkdir(dirname(this.path), { recursive: true });
    await appendFile(this.path, JSON.stringify(batch) + "\n", "utf8");
  }
}
