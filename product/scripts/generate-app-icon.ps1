[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing

$ProductRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$AssetRoot = Join-Path $ProductRoot 'apps\desktop\assets'
$PngPath = Join-Path $AssetRoot 'icon.png'
$IcoPath = Join-Path $AssetRoot 'icon.ico'
New-Item -ItemType Directory -Path $AssetRoot -Force | Out-Null

function New-RoundedRectangle([System.Drawing.RectangleF]$Rectangle, [float]$Radius) {
  $Path = [System.Drawing.Drawing2D.GraphicsPath]::new()
  $Diameter = $Radius * 2
  $Path.AddArc($Rectangle.X, $Rectangle.Y, $Diameter, $Diameter, 180, 90)
  $Path.AddArc($Rectangle.Right - $Diameter, $Rectangle.Y, $Diameter, $Diameter, 270, 90)
  $Path.AddArc($Rectangle.Right - $Diameter, $Rectangle.Bottom - $Diameter, $Diameter, $Diameter, 0, 90)
  $Path.AddArc($Rectangle.X, $Rectangle.Bottom - $Diameter, $Diameter, $Diameter, 90, 90)
  $Path.CloseFigure()
  return $Path
}

$Bitmap = [System.Drawing.Bitmap]::new(256, 256, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
$Graphics = [System.Drawing.Graphics]::FromImage($Bitmap)
try {
  $Graphics.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $Graphics.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::AntiAliasGridFit
  $Graphics.Clear([System.Drawing.Color]::Transparent)
  $ShadowPath = New-RoundedRectangle ([System.Drawing.RectangleF]::new(21, 25, 218, 218)) 43
  $CardPath = New-RoundedRectangle ([System.Drawing.RectangleF]::new(18, 18, 220, 220)) 43
  try {
    $Graphics.FillPath([System.Drawing.SolidBrush]::new([System.Drawing.Color]::FromArgb(42, 20, 62, 57)), $ShadowPath)
    $Graphics.FillPath([System.Drawing.SolidBrush]::new([System.Drawing.Color]::FromArgb(255, 154, 214, 201)), $CardPath)
    $Font = [System.Drawing.Font]::new('Malgun Gothic', 103, [System.Drawing.FontStyle]::Bold, [System.Drawing.GraphicsUnit]::Pixel)
    $Brush = [System.Drawing.SolidBrush]::new([System.Drawing.Color]::FromArgb(255, 20, 62, 57))
    $Format = [System.Drawing.StringFormat]::new()
    $Format.Alignment = [System.Drawing.StringAlignment]::Center
    $Format.LineAlignment = [System.Drawing.StringAlignment]::Center
    $Graphics.DrawString('치', $Font, $Brush, [System.Drawing.RectangleF]::new(8, 3, 240, 240), $Format)
  } finally {
    if ($Font) { $Font.Dispose() }
    if ($Brush) { $Brush.Dispose() }
    if ($Format) { $Format.Dispose() }
    $ShadowPath.Dispose()
    $CardPath.Dispose()
  }
  $Bitmap.Save($PngPath, [System.Drawing.Imaging.ImageFormat]::Png)
} finally {
  $Graphics.Dispose()
  $Bitmap.Dispose()
}

# PNG 압축 이미지를 포함하는 표준 단일 프레임 ICO를 만든다.
$PngBytes = [IO.File]::ReadAllBytes($PngPath)
$Stream = [IO.MemoryStream]::new()
$Writer = [IO.BinaryWriter]::new($Stream)
try {
  $Writer.Write([uint16]0)
  $Writer.Write([uint16]1)
  $Writer.Write([uint16]1)
  $Writer.Write([byte]0)
  $Writer.Write([byte]0)
  $Writer.Write([byte]0)
  $Writer.Write([byte]0)
  $Writer.Write([uint16]1)
  $Writer.Write([uint16]32)
  $Writer.Write([uint32]$PngBytes.Length)
  $Writer.Write([uint32]22)
  $Writer.Write($PngBytes)
  $Writer.Flush()
  [IO.File]::WriteAllBytes($IcoPath, $Stream.ToArray())
} finally {
  $Writer.Dispose()
  $Stream.Dispose()
}

Write-Host "치유 앱 아이콘 생성: $IcoPath"
