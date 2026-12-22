// Match the same stream as -map 0:v:0. Bit depth and BT.2020 alone don't imply HDR.
export function videoColor(metadata) {
  const stream = metadata.split(/\r?\n/).find((line) => /Stream #.*Video:/.test(line));
  if (!stream) {
    // Keep the probe diagnostic for mediaMessage, without exposing paths in the UI.
    throw Object.assign(new Error('В файле не найден видеопоток.'), { stderr: metadata });
  }
  if (/\bsmpte2084\b/i.test(stream)) return 'pq';
  if (/\barib-std-b67\b/i.test(stream)) return 'hlg';
  return 'sdr';
}

export function videoFilter(side, color, playback = false) {
  const scale = `scale='min(${side},iw)':'min(${side},ih)':force_original_aspect_ratio=decrease`;
  const resize = scale + ':force_divisible_by=2' + (playback ? ',fps=30' : '');
  if (color !== 'pq' && color !== 'hlg') return playback ? resize + ',format=yuv420p'
    : scale + ':out_range=full,format=yuvj420p';
  const transfer = color === 'pq' ? 'smpte2084' : 'arib-std-b67';
  // Resize before floating point conversion. Some phones mark the YUV matrix as reserved.
  return [
    resize,
    'format=yuv420p10le',
    `zscale=pin=bt2020:min=bt2020nc:tin=${transfer}:t=linear:npl=100`,
    'format=gbrpf32le',
    'zscale=p=bt709',
    'tonemap=mobius:param=0.3:desat=2:peak=10',
    playback
      ? 'zscale=t=bt709:m=bt709:r=limited,format=yuv420p'
      : 'zscale=t=iec61966-2-1:m=bt470bg:r=full,format=yuvj420p',
  ].join(',');
}
