import { BrowserRouter, Route, Routes } from 'react-router'

function Home() {
  return <h1>生活教案</h1>
}

export default function App() {
  return (
    <BrowserRouter>
      <Routes>
        <Route path="/" element={<Home />} />
      </Routes>
    </BrowserRouter>
  )
}
