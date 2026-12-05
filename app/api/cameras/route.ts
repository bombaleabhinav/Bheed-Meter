import { Camera, CreateCameraRequest } from "@/lib/schemas";
import { istIso } from "@/lib/mock/config";
import { listCameras, saveCamera } from "@/lib/store";
import { badRequest, json, readJson } from "@/lib/http";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const trainId = new URL(req.url).searchParams.get("train_id") ?? undefined;
  return json({ cameras: await listCameras(trainId) });
}

/** POST → registers a camera (name, train, coach, source, optional seat zones). No video is stored. */
export async function POST(req: Request) {
  const parsed = CreateCameraRequest.safeParse(await readJson(req));
  if (!parsed.success) return badRequest(parsed.error);
  const d = parsed.data;
  const camera = Camera.parse({
    ...d,
    camera_id: d.camera_id || `${d.train_id.replace(/^PNK-/, "")}-C${d.coach_no}-${Date.now().toString(36).toUpperCase()}`,
    created_at: istIso(),
  });
  await saveCamera(camera);
  return json(camera, { status: 201 });
}
