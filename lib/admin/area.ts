/**
 * R1378: marks the document as the admin console, <html data-area="admin">, while it is parsed, so the first paint
 * already has the admin's page scrollbar and dialog type (globals.css). Kept out of the "use client" file
 * (components/admin/AdminBoot.tsx): the panel layout is a server file and may only take components from there.
 */
export const ADMIN_AREA_SCRIPT = `try{document.documentElement.setAttribute("data-area","admin")}catch(e){}`;
