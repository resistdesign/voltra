/** One synthetic object in the existing bucket; signed URLs and credentials never leave this module. */
import { S3FileDriver } from "../../../src/api/ORM/drivers/S3FileItemDBDriver/S3FileDriver";
import { equal } from "../report";

function file(run: string) {
  const bucketName = process.env.S3_API_BUCKET_NAME;
  if (!bucketName) throw new Error("READINESS_MISSING_FILE_BUCKET");
  return {
    driver: new S3FileDriver({
      bucketName,
      urlExpirationInSeconds: 60,
      s3Config: { maxAttempts: 2 },
    }),
    location: { directory: `${run}/files`, name: "confirmation.txt" },
  };
}
export async function cleanupFile(run: string) {
  const { driver, location } = file(run);
  const response = await fetch(await driver.getFileDownloadUrl(location), {
    signal: AbortSignal.timeout(5000),
    redirect: "error",
  });
  if (response.status === 404) return;
  if (!response.ok) throw new Error(`FILE_CLEANUP_READ_${response.status}`);
  equal(await response.text(), `Voltra synthetic confirmation ${run}`);
  await driver.deleteFile(location);
  const absent = await fetch(await driver.getFileDownloadUrl(location), {
    signal: AbortSignal.timeout(5000),
    redirect: "error",
  });
  equal(absent.status, 404);
}
export async function confirmFile(run: string) {
  const { driver, location } = file(run);
  const content = `Voltra synthetic confirmation ${run}`;
  let created = false;
  try {
    const upload = await fetch(await driver.getFileUploadUrl(location), {
      method: "PUT",
      body: content,
      headers: { "If-None-Match": "*" },
      signal: AbortSignal.timeout(5000),
      redirect: "error",
    });
    equal(upload.status, 200);
    created = true;
    const downloaded = await fetch(await driver.getFileDownloadUrl(location), {
      signal: AbortSignal.timeout(5000),
      redirect: "error",
    });
    equal(downloaded.status, 200);
    equal(await downloaded.text(), content);
    return {
      object: `${run}/files/confirmation.txt`,
      bytes: new TextEncoder().encode(content).length,
      work: "1 conditional PUT, 3 GET including cleanup/absence verification, 1 DELETE; at most 2 SDK attempts",
    };
  } finally {
    if (created) await cleanupFile(run);
  }
}
