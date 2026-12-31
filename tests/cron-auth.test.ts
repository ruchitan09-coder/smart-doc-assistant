import { describe, it, expect } from "vitest";
import { isValidCronRequest } from "../src/lib/cron-auth";

function req(headers: Record<string, string> = {}) {
  return new Request("https://example.com/api/jobs/run", { headers });
}

describe("isValidCronRequest", () => {
  it("accepts the correct bearer secret", () => {
    expect(isValidCronRequest(req({ authorization: "Bearer s3cret" }), "s3cret")).toBe(true);
  });

  it("rejects a missing Authorization header", () => {
    expect(isValidCronRequest(req(), "s3cret")).toBe(false);
  });

  it("rejects a wrong secret, including one of the same length", () => {
    expect(isValidCronRequest(req({ authorization: "Bearer wrong" }), "s3cret")).toBe(false);
    expect(isValidCronRequest(req({ authorization: "Bearer s3creT" }), "s3cret")).toBe(false);
  });

  it("does not trust the x-vercel-cron header on its own", () => {
    expect(isValidCronRequest(req({ "x-vercel-cron": "1" }), "s3cret")).toBe(false);
  });

  it("fails closed when no secret is configured", () => {
    expect(isValidCronRequest(req({ authorization: "Bearer " }), undefined)).toBe(false);
    expect(isValidCronRequest(req({ authorization: "Bearer undefined" }), undefined)).toBe(false);
    expect(isValidCronRequest(req({ authorization: "Bearer " }), "")).toBe(false);
  });
});
