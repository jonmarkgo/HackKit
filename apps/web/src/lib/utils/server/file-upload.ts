import { S3 } from "./s3";
import { DeleteObjectCommand } from "@aws-sdk/client-s3";
import { db } from "db";
import { eq } from "db/drizzle";
import { userHackerData } from "db/schema";
import { staticUploads } from "config";

const RESUME_LINK_PREFIX = `${staticUploads.bucketHost}?key=${staticUploads.bucketResumeBaseUploadUrl}/`;

// Links can come from the browser, so this only deletes resume files that no
// saved registration points to. Save the new link before deleting the old file.
export async function del(url: string): Promise<boolean> {
	// The link must match its saved form exactly, or the lookup below misses it.
	if (
		!url.startsWith(RESUME_LINK_PREFIX) ||
		url.slice(RESUME_LINK_PREFIX.length).includes("/")
	)
		return false;
	const key = url.slice(`${staticUploads.bucketHost}?key=`.length);

	const cmd = new DeleteObjectCommand({
		Bucket: process.env.R2_BUCKET_NAME,
		Key: key,
	});

	try {
		const inUse = await db.query.userHackerData.findFirst({
			columns: { clerkID: true },
			where: eq(userHackerData.resume, url),
		});
		if (inUse) return false;

		await S3.send(cmd);
		return true;
	} catch (e) {
		console.log("Error occurred deleting a resume file", e);
		return false;
	}
}
