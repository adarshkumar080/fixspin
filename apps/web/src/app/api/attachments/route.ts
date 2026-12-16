import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { AppError, ERROR_CODES, sanitizeUploadedFile } from "@fixspin/shared";
import {
  getRequestId,
  requireAuthenticatedActor,
  toErrorResponse
} from "@/lib/request-context";
import { getSupabaseAdminClient } from "@/lib/supabase/admin";

export async function POST(req: Request) {
  const requestId = getRequestId(req);
  try {
    const { actor, supabase } = await requireAuthenticatedActor();
    const form = await req.formData();
    const file = form.get("file");
    const deviceId = form.get("deviceId")?.toString().trim() || null;

    if (!(file instanceof File)) {
      throw new AppError(ERROR_CODES.VALIDATION_ERROR, "A file upload is required.", 400);
    }

    if (deviceId) {
      const { data: own } = await supabase
        .from("device_ownerships")
        .select("id")
        .eq("device_id", deviceId)
        .eq("owner_id", actor.id)
        .is("ended_at", null)
        .maybeSingle();
      if (!own) {
        throw new AppError(ERROR_CODES.NOT_FOUND_OR_DENIED, "Not found or access not granted.", 404);
      }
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

    const objectPath = `${actor.id}/${deviceId ?? "general"}/${randomUUID()}.${ext}`;
    const admin = getSupabaseAdminClient();

    const { error: uploadError } = await admin.storage
      .from("fixspin-private")
      .upload(objectPath, sanitized.buffer, {
        contentType: sanitized.mimeType,
        upsert: false
      });

    if (uploadError) {
      throw new AppError(ERROR_CODES.INTERNAL_ERROR, "Failed to store uploaded file.", 500);
    }

    const { data: attachment, error: metaError } = await supabase
      .from("attachments")
      .insert({
        owner_id: actor.id,
        device_id: deviceId,
        bucket_id: "fixspin-private",
        object_path: objectPath,
        mime_type: sanitized.mimeType,
        size_bytes: sanitized.buffer.byteLength,
        exif_stripped: sanitized.exifStripped
      })
      .select("id, object_path, mime_type, size_bytes, exif_stripped, created_at")
      .single();

    if (metaError || !attachment) {
      await admin.storage.from("fixspin-private").remove([objectPath]);
      throw new AppError(ERROR_CODES.INTERNAL_ERROR, "Failed to record attachment metadata.", 500);
    }

    return NextResponse.json(
      { attachment },
      { status: 201, headers: { "x-request-id": requestId } }
    );
  } catch (err) {
    return toErrorResponse(err, requestId);
  }
}

export async function GET(req: Request) {
  const requestId = getRequestId(req);
  try {
    const { supabase } = await requireAuthenticatedActor();
    const url = new URL(req.url);
    const attachmentId = url.searchParams.get("id")?.trim();
    if (!attachmentId) {
      throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Attachment ID is required.", 400);
    }

    // RLS enforces whether current actor is authorized to read this attachment
    const { data: row, error } = await supabase
      .from("attachments")
      .select("id, bucket_id, object_path, mime_type")
      .eq("id", attachmentId)
      .maybeSingle();

    if (error || !row) {
      throw new AppError(ERROR_CODES.NOT_FOUND_OR_DENIED, "Not found or access not granted.", 404);
    }

    const admin = getSupabaseAdminClient();
    const { data: signed, error: signErr } = await admin.storage
      .from(row.bucket_id as string)
      .createSignedUrl(row.object_path as string, 60);

    if (signErr || !signed?.signedUrl) {
      throw new AppError(ERROR_CODES.INTERNAL_ERROR, "Unable to issue signed download URL.", 500);
    }

    return NextResponse.json(
      { signedUrl: signed.signedUrl, expiresInSeconds: 60 },
      { headers: { "x-request-id": requestId } }
    );
  } catch (err) {
    return toErrorResponse(err, requestId);
  }
}
