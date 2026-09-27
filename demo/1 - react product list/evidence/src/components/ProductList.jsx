import { useEffect, useState } from "react";
import { fetchProducts } from "../api/products";

export default function ProductList({ category }) {
  const [products, setProducts] = useState();

  useEffect(() => {
    fetchProducts(category).then((response) => setProducts(response.items));
  }, [category]);

  return (
    <ul className="product-list">
      {/* products is undefined until the request resolves */}
      {products.map((product) => (
        <li key={product.id}>
          {product.name} - ${product.price.toFixed(2)}
        </li>
      ))}
    </ul>
  );
}
