export async function fetchProducts(category) {
  const response = await fetch(`/api/products?category=${encodeURIComponent(category)}`);
  if (!response.ok) throw new Error(`Product request failed with ${response.status}`);
  return response.json();
}
