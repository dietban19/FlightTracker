// Unknown API paths answer JSON, not the HTML 404 page.
const notFound = () => Response.json({ error: "Not found" }, { status: 404 });

export { notFound as GET, notFound as POST, notFound as PUT, notFound as PATCH, notFound as DELETE };
