import type { NextApiRequest, NextApiResponse } from "next";
import { queryHttp } from "../../../fru-query/http-startup.mjs";

export const config = { api: { bodyParser: false } };

export default function handler(req: NextApiRequest, res: NextApiResponse) {
  return queryHttp(req, res);
}
