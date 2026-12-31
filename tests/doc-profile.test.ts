import { describe, it, expect } from "vitest";
import { profileLine, starterPrompts, usableClass, classLabel } from "../src/lib/doc-profile";
import { pickCitedSources } from "../src/lib/citations";

const base = { fileName: "report.pdf", fileType: "pdf", pageCount: 29 };

describe("doc-profile", () => {
  it("describes a document with its predicted type when confident enough", () => {
    const line = profileLine({ ...base, docClass: "report", confidence: 0.6 });
    expect(line.includes("report.pdf")).toBe(true);
    expect(line.includes("29 pages")).toBe(true);
    expect(line.includes("Report")).toBe(true);
    expect(line.includes("may be wrong")).toBe(true);
  });

  it("leaves the type out when the prediction is weak or unknown", () => {
    expect(profileLine({ ...base, docClass: "report", confidence: 0.05 }).includes("classified")).toBe(false);
    expect(profileLine({ ...base, docClass: null, confidence: null }).includes("classified")).toBe(false);
    expect(profileLine({ ...base, docClass: "not_a_class", confidence: 0.9 }).includes("classified")).toBe(false);
  });

  it("uses singular page wording", () => {
    expect(profileLine({ ...base, pageCount: 1, docClass: null, confidence: null }).includes("1 page,")).toBe(false);
    expect(profileLine({ ...base, pageCount: 1, docClass: null, confidence: null }).includes("1 page")).toBe(true);
  });

  it("tailors starter questions to the document type", () => {
    expect(starterPrompts({ docClass: "invoice", confidence: 0.9 })[0]).toBe("What is the total amount due?");
    expect(starterPrompts({ docClass: "resume", confidence: 0.9 }).includes("What skills are listed?")).toBe(true);
  });

  it("falls back to generic starters", () => {
    expect(starterPrompts(null)[0]).toBe("Summarize this document");
    expect(starterPrompts({ docClass: "invoice", confidence: 0.01 })[0]).toBe("Summarize this document");
  });

  it("exposes readable labels", () => {
    expect(classLabel("research_paper")).toBe("Research Paper");
    expect(classLabel("nonsense")).toBeNull();
    expect(usableClass({ docClass: "policy", confidence: 0.5 })).toBe("policy");
  });
});

describe("pickCitedSources with a loose match", () => {
  const chunks = ["c1", "c2", "c3"];
  it("shows nothing when the answer cites nothing and nothing closely matched", () => {
    expect(pickCitedSources("That isn't covered.", chunks, { fallbackToAll: false })).toEqual([]);
  });
  it("still shows only the cited ones when it does cite", () => {
    expect(pickCitedSources("see [Source 2]", chunks, { fallbackToAll: false })).toEqual(["c2"]);
  });
});

import { fileNoun, isImageType } from "../src/lib/doc-profile";

describe("images are called images", () => {
  it("recognises image uploads", () => {
    expect(isImageType("jpg")).toBe(true);
    expect(isImageType("PNG")).toBe(true);
    expect(isImageType("pdf")).toBe(false);
  });

  it("picks the right word for the selected files", () => {
    expect(fileNoun([{ fileType: "jpg" }])).toBe("image");
    expect(fileNoun([{ fileType: "jpg" }, { fileType: "png" }])).toBe("image");
    expect(fileNoun([{ fileType: "pdf" }, { fileType: "docx" }])).toBe("document");
    expect(fileNoun([{ fileType: "pdf" }, { fileType: "jpg" }])).toBe("file");
    expect(fileNoun([])).toBe("document");
  });

  it("tells the assistant an image is an OCR-read image", () => {
    const line = profileLine({ fileName: "white image.jpg", fileType: "jpg", pageCount: null, docClass: null, confidence: null });
    expect(line.includes("JPG image")).toBe(true);
    expect(line.includes("OCR")).toBe(true);
  });

  it("offers image-specific ideas", () => {
    expect(starterPrompts({ docClass: null, confidence: null, fileType: "jpg" })[0]).toBe("What text is in this image?");
    expect(starterPrompts({ docClass: null, confidence: null, fileType: "pdf" })[0]).toBe("Summarize this document");
  });
});
