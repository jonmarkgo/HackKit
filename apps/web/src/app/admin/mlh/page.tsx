import { notFound } from "next/navigation";
import MlhDashboard from "@/components/admin/mlh/MlhDashboard";
import { PermissionType } from "@/lib/constants/permission";
import { mlhEnabled } from "@/lib/mlh/service";
import { userHasPermission } from "@/lib/utils/server/admin";
import { getCurrentUser } from "@/lib/utils/server/user";

export default async function Page() {
	const user = await getCurrentUser();
	if (
		!mlhEnabled() ||
		!userHasPermission(user, PermissionType.MANAGE_REGISTRATION)
	)
		return notFound();

	return (
		<div className="mx-auto w-full max-w-7xl px-5">
			<h1 className="mb-4 text-2xl font-bold">MLH</h1>
			<MlhDashboard />
		</div>
	);
}
