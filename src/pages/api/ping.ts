import type { NextApiRequest, NextApiResponse } from "next";

export default function handler(_: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Content-Type", "text/plain;charset=UTF-8");
  return res.status(200).send("Hello world!");
}
