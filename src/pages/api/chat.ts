export const config = {
  runtime: "edge",
};

// Keep the upstream chat proxy disabled during the FRU evaluation.
export default function handler(req: Request) {
  if (req.method !== "POST") {
    return new Response(null, {
      headers: { Allow: "POST" },
      status: 405,
    });
  }

  return new Response(JSON.stringify({ error: { message: "Chat access is disabled during the FRU evaluation." } }), {
    headers: { "Content-Type": "application/json" },
    status: 503,
  });
}
