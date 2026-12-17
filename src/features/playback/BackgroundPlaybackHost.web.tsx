import { useEffect } from 'react';

import { usePlaybackStore } from './store';

// No PC não há WebView: o vídeo abre no próprio youtube.com, numa aba nova.
// É lá que a extensão limitadora controla o tempo assistido.
export function BackgroundPlaybackHost() {
  const video = usePlaybackStore((s) => s.video);
  const close = usePlaybackStore((s) => s.close);

  useEffect(() => {
    if (!video) {
      return;
    }

    window.open(
      `https://www.youtube.com/watch?v=${encodeURIComponent(video.videoId)}`,
      '_blank',
      'noopener,noreferrer',
    );
    close();
  }, [close, video]);

  return null;
}
