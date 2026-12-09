const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");

const { transcribeSelfHostedChunk } = require("../../src/helpers/selfHostedChunkTranscription.js");

const WAV = Buffer.from("RIFF....WAVEfmt fake-audio-bytes");

// A server that records each request and answers with `respond(req, body)`.
async function startServer(t, respond) {
  const requests = [];
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    const request = { method: req.method, url: req.url, headers: req.headers, body };
    requests.push(request);
    await respond(request, res);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const { port } = server.address();
  return { requests, url: `http://127.0.0.1:${port}/v1/audio/transcriptions` };
}

const json = (res, status, data) => {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(data));
};

// The multipart fields of a request, by name (the file field gives its filename).
async function formFields(request) {
  const form = await new Response(request.body, {
    headers: { "content-type": request.headers["content-type"] },
  }).formData();
  const fields = {};
  for (const [name, value] of form.entries()) {
    fields[name] = typeof value === "string" ? value : { filename: value.name, size: value.size };
  }
  return fields;
}

test("posts the chunk as a WAV with model, language, prompt and json format", async (t) => {
  const server = await startServer(t, (_req, res) => json(res, 200, { text: "  hello world " }));

  const result = await transcribeSelfHostedChunk(WAV, {
    endpoint: server.url,
    model: "whisper-large-v3",
    language: "de",
    prompt: "Kubernetes, OpenWhispr",
    request: { headers: { "X-Api-Key": "secret" }, redirect: "error" },
  });

  assert.deepEqual(result, { success: true, text: "hello world" });
  assert.equal(server.requests.length, 1);
  const [request] = server.requests;
  assert.equal(request.method, "POST");
  assert.equal(request.url, "/v1/audio/transcriptions");
  assert.equal(request.headers["x-api-key"], "secret");
  assert.deepEqual(await formFields(request), {
    file: { filename: "audio.wav", size: WAV.length },
    model: "whisper-large-v3",
    language: "de",
    prompt: "Kubernetes, OpenWhispr",
    response_format: "json",
  });
});

test("leaves out an unset model, an auto language and an empty prompt", async (t) => {
  const server = await startServer(t, (_req, res) => json(res, 200, { text: "ok" }));

  await transcribeSelfHostedChunk(WAV, { endpoint: server.url, language: "auto", prompt: "" });

  assert.deepEqual(await formFields(server.requests[0]), {
    file: { filename: "audio.wav", size: WAV.length },
    response_format: "json",
  });
});

test("Orukeet takes neither a language nor a prompt", async (t) => {
  const server = await startServer(t, (_req, res) => json(res, 200, { text: "ok" }));

  await transcribeSelfHostedChunk(WAV, {
    endpoint: server.url,
    model: "orukeet-v0.1.0",
    language: "en",
    prompt: "OpenWhispr",
  });

  const fields = await formFields(server.requests[0]);
  assert.equal(fields.model, "orukeet-v0.1.0");
  assert.equal("language" in fields, false);
  assert.equal("prompt" in fields, false);
});

test("a chunk that only recites the dictionary prompt reads as no text", async (t) => {
  const prompt = "Kubernetes, OpenWhispr, Grafana, Prometheus";
  const server = await startServer(t, (_req, res) => json(res, 200, { text: prompt }));

  const result = await transcribeSelfHostedChunk(WAV, { endpoint: server.url, prompt });

  assert.deepEqual(result, { success: true, text: "" });
});

test("ordinary speech that mentions a dictionary word is kept", async (t) => {
  const prompt = "Kubernetes, OpenWhispr, Grafana, Prometheus";
  const text = "We should deploy the new build to Kubernetes before the demo tomorrow.";
  const server = await startServer(t, (_req, res) => json(res, 200, { text }));

  const result = await transcribeSelfHostedChunk(WAV, { endpoint: server.url, prompt });

  assert.deepEqual(result, { success: true, text });
});

test("an HTTP error is a failure carrying its status", async (t) => {
  const server = await startServer(t, (_req, res) => json(res, 500, { error: "boom" }));

  const result = await transcribeSelfHostedChunk(WAV, { endpoint: server.url });

  assert.equal(result.success, false);
  assert.equal(result.code, "HTTP_ERROR");
  assert.equal(result.status, 500);
});

test("an unreadable body is a failure, not a crash", async (t) => {
  const server = await startServer(t, (_req, res) => {
    res.writeHead(200, { "content-type": "text/html" });
    res.end("<html>proxy page</html>");
  });

  const result = await transcribeSelfHostedChunk(WAV, { endpoint: server.url });

  assert.equal(result.success, false);
  assert.equal(result.code, "BAD_RESPONSE");
});

test("a redirect is refused when the request says so", async (t) => {
  const server = await startServer(t, (_req, res) => {
    res.writeHead(307, { location: "http://127.0.0.1:1/elsewhere" });
    res.end();
  });

  const result = await transcribeSelfHostedChunk(WAV, {
    endpoint: server.url,
    request: { headers: { "X-Api-Key": "secret" }, redirect: "error" },
  });

  assert.equal(result.success, false);
  assert.equal(result.code, "NETWORK_ERROR");
  assert.equal(server.requests.length, 1);
});

test("an aborted request reports ABORTED", async (t) => {
  const server = await startServer(t, () => {
    // Never answers.
  });
  const controller = new AbortController();

  const pending = transcribeSelfHostedChunk(WAV, {
    endpoint: server.url,
    signal: controller.signal,
  });
  setTimeout(() => controller.abort(), 20);

  const result = await pending;
  assert.equal(result.success, false);
  assert.equal(result.code, "ABORTED");
});

test("a policy-blocked fetch keeps its code so callers can stop", async () => {
  const result = await transcribeSelfHostedChunk(WAV, {
    endpoint: "http://192.168.1.5/v1/audio/transcriptions",
    fetchImpl: async () => {
      throw Object.assign(new Error("Blocked by device policy"), {
        code: "DEVICE_POLICY_BLOCKED",
      });
    },
  });

  assert.deepEqual(result, {
    success: false,
    error: "Blocked by device policy",
    code: "DEVICE_POLICY_BLOCKED",
  });
});

test("nothing is posted without an endpoint or audio", async () => {
  let called = false;
  const fetchImpl = async () => {
    called = true;
  };
  assert.equal((await transcribeSelfHostedChunk(WAV, { fetchImpl })).code, "NO_ENDPOINT");
  assert.equal(
    (await transcribeSelfHostedChunk(Buffer.alloc(0), { endpoint: "http://x", fetchImpl })).code,
    "NO_AUDIO"
  );
  assert.equal(called, false);
});

test("a prompt recited after real speech is cut from the chunk", async (t) => {
  const prompt = "SpaceTerm, OpenWhispr, Parakeet";
  const server = await startServer(t, (_req, res) =>
    json(res, 200, { text: "Real live words. SpaceTerm, OpenWhispr." })
  );

  const result = await transcribeSelfHostedChunk(WAV, { endpoint: server.url, prompt });

  assert.deepEqual(result, { success: true, text: "Real live words." });
});
