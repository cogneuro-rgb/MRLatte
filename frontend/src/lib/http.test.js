import { apiFetch, apiJson, ApiError, ensureOk, errorText, OFFLINE_MESSAGE } from "./http";

const res = (status, body) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => {
    if (body === undefined) throw new SyntaxError("not json");
    return body;
  },
});

afterEach(() => { delete global.fetch; });

test("a string detail is shown as the server wrote it", () => {
  expect(errorText("Lesion is empty.", 400)).toBe("Lesion is empty.");
});

test("FastAPI validation errors name the fields, not [object Object]", () => {
  const detail = [
    { loc: ["body", "lesion"], msg: "Field required", type: "missing" },
    { loc: ["body", "nperm"], msg: "Input should be a valid integer", type: "int_parsing" },
  ];
  const text = errorText(detail, 422);
  expect(text).not.toMatch(/object Object/);
  expect(text).toMatch(/lesion, nperm/);
});

test("no detail falls back to a plain sentence with the status", () => {
  expect(errorText(undefined, 503)).toMatch(/Module store.*\(HTTP 503\)/);
  expect(errorText("", 502)).toMatch(/unexpected error.*\(HTTP 502\)/);
  expect(errorText(null, 418)).toMatch(/refused.*\(HTTP 418\)/);
});

test("ensureOk throws an ApiError carrying status and detail", async () => {
  await expect(ensureOk(res(404, { detail: "No such job." }))).rejects.toMatchObject({
    name: "ApiError", status: 404, message: "No such job.", detail: "No such job.",
  });
  const r = res(200, {});
  await expect(ensureOk(r)).resolves.toBe(r);
});

test("a non-JSON error body still gives a readable message", async () => {
  await expect(ensureOk(res(500))).rejects.toThrow(/unexpected error.*HTTP 500/);
});

test("an `error` field is used when there is no `detail`", async () => {
  await expect(ensureOk(res(400, { error: "Bad atlas." }))).rejects.toThrow("Bad atlas.");
});

test("a network failure says the service can't be reached", async () => {
  global.fetch = jest.fn().mockRejectedValue(new TypeError("Failed to fetch"));
  const err = await apiFetch("/api/x").catch((e) => e);
  expect(err).toBeInstanceOf(ApiError);
  expect(err.message).toBe(OFFLINE_MESSAGE);
  expect(err.status).toBe(0);
});

test("an abort is passed through, not reworded", async () => {
  const abort = Object.assign(new Error("aborted"), { name: "AbortError" });
  global.fetch = jest.fn().mockRejectedValue(abort);
  await expect(apiFetch("/api/x")).rejects.toBe(abort);
});

test("apiJson returns the body of an ok response", async () => {
  global.fetch = jest.fn().mockResolvedValue(res(200, { id: "j1" }));
  await expect(apiJson("/api/x", { method: "POST" })).resolves.toEqual({ id: "j1" });
  expect(global.fetch).toHaveBeenCalledWith("/api/x", { method: "POST" });
});
