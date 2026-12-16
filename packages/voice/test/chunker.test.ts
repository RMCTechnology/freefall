import { describe, expect, it } from "vitest";
import { SentenceChunker } from "../src/tts/chunker.ts";

describe("SentenceChunker", () => {
  it("cuts the first chunk at the first clause for fast first audio", () => {
    const chunks = SentenceChunker.chunk("Okay, I'll send the email to Ayşe now. Then I will close the window. Done!");
    expect(chunks[0]).toBe("Okay, I'll send the email to Ayşe now.");
    const c2 = SentenceChunker.chunk("Alright then, opening your downloads folder and sorting by date. It may take a second.");
    expect(c2[0]).toBe("Alright then,");
    expect(c2.slice(1)).toEqual(["opening your downloads folder and sorting by date.", "It may take a second."]);
  });

  it("streams deltas and emits chunks as soon as boundaries are certain", () => {
    const c = new SentenceChunker();
    expect(c.push("Tamam, e-postayı")).toEqual([]);
    expect(c.push(" gönderiyorum. Sonra")).toEqual(["Tamam, e-postayı gönderiyorum."]);
    expect(c.push(" pencereyi kapatacağım")).toEqual([]);
    expect(c.flush()).toEqual(["Sonra pencereyi kapatacağım"]);
  });

  it("does not split on abbreviations, initials or decimals", () => {
    const chunks = SentenceChunker.chunk("Dr. Smith said the rate is 3.5 percent, e.g. lower than J. Doe expected. Sn. Yılmaz ile 3. kattaki toplantı yarın.");
    expect(chunks).toEqual(["Dr. Smith said the rate is 3.5 percent,", "e.g. lower than J. Doe expected.", "Sn. Yılmaz ile 3. kattaki toplantı yarın."]);
  });

  it("merges very short sentences and caps long runs", () => {
    expect(SentenceChunker.chunk("Hi. Ok. Let me open the settings window for you.")).toEqual(["Hi. Ok. Let me open the settings window for you."]);
    const long = "word ".repeat(200).trim();
    const chunks = SentenceChunker.chunk(long, { maxChars: 50 });
    expect(chunks.every((c) => c.length <= 50)).toBe(true);
    expect(chunks.join(" ")).toBe(long);
  });

  it("returns nothing for empty input", () => {
    expect(SentenceChunker.chunk("   ")).toEqual([]);
  });
});
