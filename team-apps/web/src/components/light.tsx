import { useEffect, useState } from 'react';
import { useArt } from '../lib/art';
import { useStore } from '../lib/store';

type Layer = { id: number; url: string };
let layerId = 0;

/* The room behind everything, lit by the app in focus. Two layers cross over
   when the light changes. */
export function Light({ dim }: { dim: boolean }) {
  const art = useArt(
    useStore((value) => value.light),
    0.3,
  );
  const [layers, setLayers] = useState<Layer[]>([]);
  useEffect(() => {
    if (!art) return;
    setLayers((now) =>
      now.at(-1)?.url === art ? now : [...now.slice(-1), { id: ++layerId, url: art }],
    );
    const timer = setTimeout(() => setLayers((now) => now.slice(-1)), 1600);
    return () => clearTimeout(timer);
  }, [art]);
  return (
    <div className={`light ${dim ? 'is-dim' : ''}`} aria-hidden="true">
      <div className="light-field">
        <i className="light-rest" />
        {layers.map((layer) => (
          <img key={layer.id} src={layer.url} alt="" />
        ))}
      </div>
    </div>
  );
}
