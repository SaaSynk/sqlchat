import type { NextApiRequest, NextApiResponse } from "next";

// Disabled until server-side identity, authorization and tenant isolation exist.
export default function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "POST") return res.status(405).end();
  return res.status(503).json({ message: "Database access is disabled." });
}
