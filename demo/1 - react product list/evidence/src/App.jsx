import ProductList from "./components/ProductList";

export default function App() {
  return (
    <main>
      <h1>Products</h1>
      <ProductList category="featured" />
    </main>
  );
}
