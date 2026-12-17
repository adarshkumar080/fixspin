import { randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import { ObjectId } from "mongodb";
import { NextResponse } from "next/server";
import { AppError, ERROR_CODES, sanitizeUploadedFile } from "@fixspin/shared";
import {
  getRequestId,
  requireAuthenticatedActor,
  toErrorResponse
} from "@/lib/request-context";
import { getGridFSBucket } from "@/lib/db/mongo";
import { hasActiveDeviceGrant, isCurrentDeviceOwner } from "@/lib/db/permissions";

export async function POST(req: Request) {
  const requestId = getRequestId(req);
  try {
    const { actor, db } = await requireAuthenticatedActor(req);
    const form = await req.formData();
    const file = form.get("file");
    const deviceId = form.get("deviceId")?.toString().trim() || null;

    if (!(file instanceof File)) {
      throw new AppError(ERROR_CODES.VALIDATION_ERROR, "A file upload is required.", 400);
    }

    if (deviceId && !(await isCurrentDeviceOwner(db, deviceId, actor.id))) {
      throw new AppError(ERROR_CODES.NOT_FOUND_OR_DENIED, "Not found or access not granted.", 404);
    }

    const rawBytes = new Uint8Array(await file.arrayBuffer());
    let sanitized;
    try {
      sanitized = sanitizeUploadedFile(rawBytes, file.type);
    } catch (e) {
      throw new AppError(
        ERROR_CODES.VALIDATION_ERROR,
        e instanceof Error ? e.message : "Invalid file upload.",
        400
      );
    }

    const ext =
      sanitized.mimeType === "image/jpeg"
        ? "jpg"
        : sanitized.mimeType === "image/png"
          ? "png"
          : sanitized.mimeType === "image/webp"
            ? "webp"
            : "pdf";

    const id = randomUUID();
    const objectPath = `${actor.id}/${deviceId ?? "general"}/${id}.${ext}`;
    const bucket = await getGridFSBucket();

    const fileId = await new Promise<ObjectId>((resolve, reject) => {
      const uploadStream = bucket.openUploadStream(objectPath, {
        metadata: {
          ownerId: actor.id,
          deviceId,
          mimeType: sanitized.mimeType
        }
      });
      uploadStream.on("finish", () => resolve(uploadStream.id as ObjectId));
      uploadStream.on("error", reject);
      Readable.from(Buffer.from(sanitized.buffer)).pipe(uploadStream);
    });

    const now = new Date();
    const doc = {
      _id: id as unknown as never,
      id,
      ownerId: actor.id,
      deviceId,
      repairJobId: null,
      gridFsFileId: fileId.toHexString(),
      objectPath,
      mimeType: sanitized.mimeType,
      sizeBytes: sanitized.buffer.byteLength,
      exifStripped: sanitized.exifStripped,
      createdAt: now
    };
    await db.collection("attachments").insertOne(doc);

    return NextResponse.json(
      {
        attachment: {
          id: doc.id,
          object_path: doc.objectPath,
          mime_type: doc.mimeType,
          size_bytes: doc.sizeBytes,
          exif_stripped: doc.exifStripped,
          created_at: doc.createdAt.toISOString()
        }
      },
      { status: 201, headers: { "x-request-id": requestId } }
    );
  } catch (err) {
    return toErrorResponse(err, requestId);
  }
}

export async function GET(req: Request) {
  const requestId = getRequestId(req);
  try {
    const { actor, db } = await requireAuthenticatedActor(req);
    const url = new URL(req.url);
    const attachmentId = url.searchParams.get("id")?.trim();
    if (!attachmentId) {
      throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Attachment ID is required.", 400);
    }

    const row = await db
      .collection<{
        id: string;
        ownerId: string;
        deviceId: string | null;
        gridFsFileId: string;
        mimeType: string;
      }>("attachments")
      .findOne({ id: attachmentId });

    if (!row) {
      throw new AppError(ERROR_CODES.NOT_FOUND_OR_DENIED, "Not found or access not granted.", 404);
    }

    const authorized =
      actor.role === "platform_admin" ||
      row.ownerId === actor.id ||
      (row.deviceId !== null &&
        ((await isCurrentDeviceOwner(db, row.deviceId, actor.id)) ||
          (await hasActiveDeviceGrant(db, row.deviceId, actor.id, "view_passport")) ||
          (await hasActiveDeviceGrant(db, row.deviceId, actor.id, "view_repairs"))));

    if (!authorized) {
      throw new AppError(ERROR_CODES.NOT_FOUND_OR_DENIED, "Not found or access not granted.", 404);
    }

    const bucket = await getGridFSBucket();
    const downloadStream = bucket.openDownloadStream(new ObjectId(row.gridFsFileId));
    const chunks: Buffer[] = [];
    await new Promise<void>((resolve, reject) => {
      downloadStream.on("data", (chunk: Buffer) => chunks.push(chunk));
      downloadStream.on("end", () => resolve());
      downloadStream.on("error", reject);
    });

    const bodyBytes = Buffer.concat(chunks);
    return new NextResponse(bodyBytes, {
      status: 200,
      headers: {
        "Content-Type": row.mimeType,
        "Content-Disposition": "inline",
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "private, no-store",
        "x-request-id": requestId
      }
    });
  } catch (err) {
    return toErrorResponse(err, requestId);
  }
}
