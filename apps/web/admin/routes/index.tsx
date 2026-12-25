import { redirect } from "react-router";

// The admin opens on the overview (TASK-0775): what needs the Owner, the model money, and what reached readers today.
export function loader() {
  throw redirect("/admin/overview");
}

export default function AdminIndex() {
  return null;
}
