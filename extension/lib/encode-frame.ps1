$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName PresentationCore,WindowsBase
$references = @([Windows.Media.Imaging.BitmapSource].Assembly.Location, [Windows.Int32Rect].Assembly.Location, 'System.dll', 'System.Xaml.dll')
Add-Type -ReferencedAssemblies $references -TypeDefinition @"
using System;
using System.IO;
using System.Windows;
using System.Windows.Media;
using System.Windows.Media.Imaging;

public static class FrameShelfEncoder {
    // AE's direct frame already carries RGB multiplied by alpha.
    // Composite those samples over white before reducing to 8-bit JPEG.
    private static void SaveJpeg(BitmapFrame source, bool wide, string output) {
        int width = source.PixelWidth, height = source.PixelHeight;
        int stride = checked(width * (wide ? 8 : 4)), rgbStride = checked(width * 3);
        int rows = Math.Min(height, 64);
        var input = new byte[checked(stride * rows)];
        var rgb = new byte[checked(rgbStride * rows)];
        var bitmap = new WriteableBitmap(width, height, source.DpiX, source.DpiY, PixelFormats.Bgr24, null);
        for (int y = 0; y < height; y += rows) {
            var rect = new Int32Rect(0, y, width, Math.Min(rows, height-y));
            source.CopyPixels(rect, input, stride, 0);
            for (int i = 0; i < rect.Height * width; i++) {
                if (wide) {
                    int p = i * 8, white = 65535 - BitConverter.ToUInt16(input, p+6);
                    for (int c = 0; c < 3; c++) {
                        int sample = BitConverter.ToUInt16(input, p+(2-c)*2);
                        rgb[i*3+c] = (byte)((Math.Min(65535, sample + white) + 128) / 257);
                    }
                } else {
                    int p = i * 4, white = 255 - input[p+3];
                    for (int c = 0; c < 3; c++)
                        rgb[i*3+c] = (byte)Math.Min(255, input[p+c] + white);
                }
            }
            bitmap.WritePixels(rect, rgb, rgbStride, 0);
        }
        var encoder = new JpegBitmapEncoder { QualityLevel = 92 };
        encoder.Frames.Add(BitmapFrame.Create(bitmap, null, null, source.ColorContexts));
        using (var dest = new FileStream(output, FileMode.CreateNew)) encoder.Save(dest);
    }

    private static byte ToByte(byte[] bytes, int offset) {
        return (byte)((BitConverter.ToUInt16(bytes, offset) + 128) / 257);
    }

    public static void Convert(string input, string output) {
        using (var stream = File.OpenRead(input)) {
            var source = new PngBitmapDecoder(stream, BitmapCreateOptions.PreservePixelFormat | BitmapCreateOptions.IgnoreColorProfile, BitmapCacheOption.Default).Frames[0];
            bool wide = source.Format == PixelFormats.Rgba64;
            if (!wide && source.Format != PixelFormats.Bgra32)
                throw new InvalidDataException("Expected an 8-bit or 16-bit RGBA PNG, received " + source.Format);
            if (Path.GetExtension(output) == ".jpg") {
                SaveJpeg(source, wide, output);
                return;
            }
            int width = source.PixelWidth, height = source.PixelHeight;
            int stride = checked(width * (wide ? 8 : 4));
            int rows = Math.Min(height, 64);
            var bytes = new byte[checked(stride * rows)];
            bool reduce = wide && Environment.GetEnvironmentVariable("FRAMESHELF_PNG8") == "1";
            int outputStride = reduce ? checked(width * 4) : stride;
            var outputBytes = reduce ? new byte[checked(outputStride * rows)] : bytes;
            var bitmap = new WriteableBitmap(width, height, source.DpiX, source.DpiY, reduce ? PixelFormats.Bgra32 : source.Format, null);
            for (int y = 0; y < height; y += rows) {
                var rect = new Int32Rect(0, y, width, Math.Min(rows, height-y));
                source.CopyPixels(rect, bytes, stride, 0);
                int end = rect.Height * stride;
                if (wide) {
                    for (int p = 0; p < end; p += 8) {
                        uint alpha = (uint)(bytes[p+6] | bytes[p+7] << 8);
                        if (alpha == 0 || alpha == 65535) continue;
                        for (int c = p; c < p+6; c += 2) {
                            uint sample = (uint)(bytes[c] | bytes[c+1] << 8);
                            uint value = Math.Min(65535u, (sample * 65535u + alpha/2) / alpha);
                            bytes[c] = (byte)value;
                            bytes[c+1] = (byte)(value >> 8);
                        }
                    }
                } else {
                    for (int p = 0; p < end; p += 4) {
                        int alpha = bytes[p+3];
                        if (alpha == 0 || alpha == 255) continue;
                        for (int c = p; c < p+3; c++)
                            bytes[c] = (byte)Math.Min(255, (bytes[c]*255 + alpha/2)/alpha);
                    }
                }
                if (reduce) {
                    // Quantize straight RGBA16 to BGRA8 after alpha correction.
                    for (int src = 0, dst = 0; src < end; src += 8, dst += 4) {
                        outputBytes[dst] = ToByte(bytes, src + 4);
                        outputBytes[dst + 1] = ToByte(bytes, src + 2);
                        outputBytes[dst + 2] = ToByte(bytes, src);
                        outputBytes[dst + 3] = ToByte(bytes, src + 6);
                    }
                }
                bitmap.WritePixels(rect, outputBytes, outputStride, 0);
            }
            var encoder = new PngBitmapEncoder();
            encoder.Frames.Add(BitmapFrame.Create(bitmap, null, null, source.ColorContexts));
            using (var dest = new FileStream(output, FileMode.CreateNew)) encoder.Save(dest);
            string thumb = Environment.GetEnvironmentVariable("FRAMESHELF_THUMB");
            if (!String.IsNullOrEmpty(thumb)) {
                double scale = Math.Min(1.0, 240.0 / Math.Max(width, height));
                var small = new TransformedBitmap(bitmap, new ScaleTransform(scale, scale));
                var png = new PngBitmapEncoder();
                png.Frames.Add(BitmapFrame.Create(small));
                using (var dest = new FileStream(thumb, FileMode.CreateNew)) png.Save(dest);
            }
        }
    }
}
"@
[FrameShelfEncoder]::Convert($env:FRAMESHELF_INPUT, $env:FRAMESHELF_OUTPUT)
