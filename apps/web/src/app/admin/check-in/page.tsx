import CheckinScanner from "@/components/admin/scanner/CheckinScanner";
import { getUser } from "db/functions";
import { userHasPermission } from "@/lib/utils/server/admin";
import { PermissionType } from "@/lib/constants/permission";
import { notFound } from "next/navigation";
import { getCurrentUser } from "@/lib/utils/server/user";
import { getMlhLink, mlhEnabled, syncUser } from "@/lib/mlh/service";

export default async function Page({
	searchParams,
}: {
	searchParams: { [key: string]: string | undefined };
}) {
	const user = await getCurrentUser();
	if (!userHasPermission(user, PermissionType.CHECK_IN)) {
		return notFound();
	}

	if (!searchParams.user)
		return (
			<div>
				<CheckinScanner
					hasScanned={false}
					checkedIn={null}
					scanUser={null}
					hasRSVP={null}
					mlhStatus={null}
				/>
			</div>
		);

	// Catches someone who canceled on MLH since their last visit.
	if (mlhEnabled())
		await syncUser(searchParams.user, { force: true, profile: false });
	const scanUser = await getUser(searchParams.user);
	if (!scanUser) {
		return (
			<div>
				<CheckinScanner
					hasScanned={true}
					checkedIn={null}
					scanUser={null}
					hasRSVP={null}
					mlhStatus={null}
				/>
			</div>
		);
	}

	const mlhLink = mlhEnabled()
		? await getMlhLink(scanUser.clerkID)
		: undefined;

	return (
		<div>
			<CheckinScanner
				hasScanned={true}
				checkedIn={scanUser.checkinTimestamp != null}
				scanUser={scanUser}
				hasRSVP={scanUser.isRSVPed}
				mlhStatus={mlhLink?.participationStatus ?? null}
			/>
		</div>
	);
}

export const dynamic = "force-dynamic";
