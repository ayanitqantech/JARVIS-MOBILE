import type { DriveBackupEntry, EncryptedBackupEnvelope } from "./types";

const DRIVE_API_BASE = "https://www.googleapis.com/drive/v3/files";
const DRIVE_UPLOAD_BASE = "https://www.googleapis.com/upload/drive/v3/files";
const BACKUP_FOLDER_NAME = "JARVIS Mobile Backups";

async function ensureJarvisDriveFolder(accessToken: string): Promise<string> {
  const q = encodeURIComponent(
    `name = '${BACKUP_FOLDER_NAME}' and mimeType = 'application/vnd.google-apps.folder' and trashed = false`
  );
  const searchRes = await fetch(
    `${DRIVE_API_BASE}?q=${q}&fields=files(id,name)&spaces=drive`,
    {
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
    }
  );
  if (!searchRes.ok) {
    throw new Error(
      `Google Drive folder lookup failed (HTTP ${searchRes.status}).`
    );
  }
  const searchData = (await searchRes.json()) as {
    files?: Array<{ id?: string }>;
  };
  if (searchData.files?.[0]?.id) {
    return searchData.files[0].id;
  }

  const createRes = await fetch(DRIVE_API_BASE, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      name: BACKUP_FOLDER_NAME,
      mimeType: "application/vnd.google-apps.folder",
    }),
  });
  if (!createRes.ok) {
    throw new Error(
      `Unable to create "${BACKUP_FOLDER_NAME}" folder on Google Drive (HTTP ${createRes.status}).`
    );
  }
  const created = (await createRes.json()) as { id?: string };
  if (!created.id) {
    throw new Error("Google Drive folder creation did not return an ID.");
  }
  return created.id;
}

export async function listDriveBackups(
  accessToken: string,
  ownerUid: string
): Promise<DriveBackupEntry[]> {
  const folderId = await ensureJarvisDriveFolder(accessToken);
  const q = encodeURIComponent(
    `'${folderId}' in parents and trashed = false`
  );
  const fields = encodeURIComponent(
    "files(id,name,createdTime,size,appProperties)"
  );
  const res = await fetch(
    `${DRIVE_API_BASE}?q=${q}&fields=${fields}&orderBy=createdTime desc&pageSize=30`,
    {
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
    }
  );

  if (!res.ok) {
    throw new Error(
      `Unable to list Google Drive backups (HTTP ${res.status}).`
    );
  }

  const data = (await res.json()) as {
    files?: Array<{
      id?: string;
      name?: string;
      createdTime?: string;
      size?: string;
      appProperties?: Record<string, string>;
    }>;
  };

  return (data.files || [])
    .filter(
      (f) =>
        f.id &&
        f.appProperties?.jarvisApp === "1" &&
        f.appProperties?.ownerUid === ownerUid
    )
    .map((f) => ({
      fileId: f.id!,
      name: f.name || "jarvis-backup.json",
      createdTime: f.createdTime || new Date().toISOString(),
      sizeBytes: Number(f.size) || 0,
      ownerUid: f.appProperties?.ownerUid || ownerUid,
      contentHash: f.appProperties?.contentHash || "",
      formatVersion: Number(f.appProperties?.formatVersion) || 2,
    }));
}

export async function uploadDriveBackup(params: {
  accessToken: string;
  fileName: string;
  envelope: EncryptedBackupEnvelope;
}): Promise<DriveBackupEntry> {
  const { accessToken, fileName, envelope } = params;
  const folderId = await ensureJarvisDriveFolder(accessToken);

  const boundary = `jarvis_bkp_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const metadata = {
    name: fileName,
    parents: [folderId],
    mimeType: "application/json",
    appProperties: {
      jarvisApp: "1",
      ownerUid: envelope.ownerUid,
      contentHash: envelope.contentHash,
      formatVersion: String(envelope.formatVersion),
    },
  };

  const body =
    `--${boundary}\r\n` +
    `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
    `${JSON.stringify(metadata)}\r\n` +
    `--${boundary}\r\n` +
    `Content-Type: application/json\r\n\r\n` +
    `${JSON.stringify(envelope)}\r\n` +
    `--${boundary}--`;

  const res = await fetch(`${DRIVE_UPLOAD_BASE}?uploadType=multipart&fields=id,name,createdTime,size,appProperties`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": `multipart/related; boundary=${boundary}`,
    },
    body,
  });

  if (!res.ok) {
    throw new Error(
      `Failed to upload encrypted backup to Google Drive (HTTP ${res.status}).`
    );
  }

  const file = (await res.json()) as {
    id?: string;
    name?: string;
    createdTime?: string;
    size?: string;
  };

  return {
    fileId: file.id || envelope.backupId,
    name: file.name || fileName,
    createdTime: file.createdTime || new Date(envelope.createdAtMs).toISOString(),
    sizeBytes: Number(file.size) || JSON.stringify(envelope).length,
    ownerUid: envelope.ownerUid,
    contentHash: envelope.contentHash,
    formatVersion: envelope.formatVersion,
  };
}

export async function downloadDriveBackup(
  accessToken: string,
  fileId: string
): Promise<EncryptedBackupEnvelope> {
  const res = await fetch(
    `${DRIVE_API_BASE}/${encodeURIComponent(fileId)}?alt=media`,
    {
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
    }
  );
  if (!res.ok) {
    throw new Error(
      `Failed to download backup from Google Drive (HTTP ${res.status}).`
    );
  }
  return (await res.json()) as EncryptedBackupEnvelope;
}

export async function deleteDriveBackup(
  accessToken: string,
  fileId: string
): Promise<void> {
  const res = await fetch(`${DRIVE_API_BASE}/${encodeURIComponent(fileId)}`, {
    method: "DELETE",
    headers: {
      Authorization: `Bearer ${accessToken}`,
    },
  });
  if (!res.ok && res.status !== 204) {
    throw new Error(
      `Failed to delete backup from Google Drive (HTTP ${res.status}).`
    );
  }
}
