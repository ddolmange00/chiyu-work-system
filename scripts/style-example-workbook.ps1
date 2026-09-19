[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
$ProductRoot = (Resolve-Path -LiteralPath '.').Path
$WorkbookPath = Join-Path $ProductRoot 'outputs\archive-import-validation\치유_예시데이터_입력검수.xlsx'
if (-not (Test-Path -LiteralPath $WorkbookPath)) { throw "예시 워크북을 찾을 수 없습니다: $WorkbookPath" }

$excel = $null
$book = $null
try {
  try { $excel = New-Object -ComObject Excel.Application } catch {
    Write-Warning 'Microsoft Excel이 없어 기본 형식의 예시 워크북을 사용합니다.'
    exit 0
  }
  $excel.Visible = $false
  $excel.DisplayAlerts = $false
  $excel.ScreenUpdating = $false
  $book = $excel.Workbooks.Open($WorkbookPath, 0, $false)

  foreach ($sheet in $book.Worksheets) {
    $sheet.Activate()
    $excel.ActiveWindow.DisplayGridlines = $false
    $used = $sheet.UsedRange
    $used.Font.Name = '맑은 고딕'
    $used.Font.Size = 10
    $used.VerticalAlignment = -4160 # xlTop

    if ($sheet.Name -eq '사용안내') {
      $sheet.Columns.Item('A').ColumnWidth = 18
      $sheet.Columns.Item('B').ColumnWidth = 100
      $sheet.Rows.Item(1).RowHeight = 34
      $sheet.Range('A1:B1').Interior.Color = 3748145
      $sheet.Range('A1:B1').Font.Color = 16777215
      $sheet.Range('A1:B1').Font.Bold = $true
      $sheet.Range('A1:B1').Font.Size = 18
      $sheet.Range('A2:A10').Interior.Color = 15658734
      $sheet.Range('A2:A10').Font.Color = 3629080
      $sheet.Range('A2:A10').Font.Bold = $true
      $sheet.Range('B2:B10').WrapText = $true
      $sheet.Range('A2:B10').Rows.RowHeight = 38
      $sheet.Range('A2:B10').Borders.Item(9).Color = 14277081 # xlEdgeBottom
      $sheet.PageSetup.Orientation = 2
      $sheet.PageSetup.Zoom = $false
      $sheet.PageSetup.FitToPagesWide = 1
      $sheet.PageSetup.FitToPagesTall = 1
      $sheet.PageSetup.PrintArea = '$A$1:$B$10'
      continue
    }

    $headerRow = if ($sheet.Name -eq '난청') { 6 } else { 5 }
    $lastRow = $used.Row + $used.Rows.Count - 1
    $lastColumn = $used.Column + $used.Columns.Count - 1
    $title = $sheet.Range($sheet.Cells.Item(1, 1), $sheet.Cells.Item(1, [Math]::Min($lastColumn, 8)))
    $title.Interior.Color = 3748145
    $title.Font.Color = 16777215
    $title.Font.Bold = $true
    $title.Font.Size = 16
    $title.VerticalAlignment = -4108 # xlCenter
    $sheet.Rows.Item(1).RowHeight = 30

    $intro = $sheet.Range($sheet.Cells.Item(2, 1), $sheet.Cells.Item($headerRow - 1, [Math]::Min($lastColumn, 12)))
    $intro.Interior.Color = 15658734
    $intro.Font.Color = 3629080
    $intro.WrapText = $true
    $sheet.Range($sheet.Cells.Item(2, 1), $sheet.Cells.Item($headerRow - 1, 1)).Font.Bold = $true

    $headers = $sheet.Range($sheet.Cells.Item($headerRow, 1), $sheet.Cells.Item($headerRow, $lastColumn))
    $headers.Interior.Color = 6257489
    $headers.Font.Color = 16777215
    $headers.Font.Bold = $true
    $headers.HorizontalAlignment = -4108 # xlCenter
    $headers.VerticalAlignment = -4108
    $headers.WrapText = $true
    $sheet.Rows.Item($headerRow).RowHeight = 38

    if ($lastRow -gt $headerRow) {
      $data = $sheet.Range($sheet.Cells.Item($headerRow + 1, 1), $sheet.Cells.Item($lastRow, $lastColumn))
      $data.Interior.Color = 14281215
      $data.WrapText = $true
      $data.Borders.Color = 14869218
      $data.Borders.Weight = 2
      $data.Rows.RowHeight = 72
      for ($row = $headerRow + 1; $row -le $lastRow; $row++) {
        $outcome = [string]$sheet.Cells.Item($row, 12).Text
        if ($outcome -match '^(인정|변경인정|취소|일부인정|일부취소)$') {
          $sheet.Cells.Item($row, 12).Interior.Color = 14277081
          $sheet.Cells.Item($row, 12).Font.Color = 3629080
          $sheet.Cells.Item($row, 12).Font.Bold = $true
        } elseif ($outcome -match '^(불승인|불인정|부지급|기각|각하)$') {
          $sheet.Cells.Item($row, 12).Interior.Color = 13421823
          $sheet.Cells.Item($row, 12).Font.Color = 192
          $sheet.Cells.Item($row, 12).Font.Bold = $true
        }
      }
    }

    $widths = @(15, 14, 16, 20, 12, 13, 14, 13, 12, 12, 14, 14, 14, 38, 20, 20, 14, 22, 46, 48, 36, 36, 38, 34, 30, 34, 38, 24)
    for ($column = 1; $column -le $lastColumn; $column++) {
      $sheet.Columns.Item($column).ColumnWidth = if ($column -le $widths.Count) { $widths[$column - 1] } else { 18 }
    }
    $sheet.Range($sheet.Cells.Item($headerRow + 1, 6), $sheet.Cells.Item($lastRow, 8)).NumberFormat = 'yyyy-mm-dd'
    $sheet.Range($sheet.Cells.Item($headerRow + 1, 13), $sheet.Cells.Item($lastRow, 13)).NumberFormat = 'yyyy-mm-dd'
    $excel.ActiveWindow.SplitColumn = 3
    $excel.ActiveWindow.SplitRow = $headerRow
    $excel.ActiveWindow.FreezePanes = $true
    $sheet.PageSetup.Orientation = 2
    $sheet.PageSetup.Zoom = $false
    $sheet.PageSetup.FitToPagesWide = 2
    $sheet.PageSetup.FitToPagesTall = 1
    $sheet.PageSetup.PrintArea = $used.Address()
  }

  $book.Worksheets.Item('사용안내').Activate()
  $book.Save()
  Write-Output "예시 워크북 서식 적용 완료: $WorkbookPath"
} finally {
  if ($book) {
    $book.Close($false)
    [Runtime.InteropServices.Marshal]::ReleaseComObject($book) | Out-Null
  }
  if ($excel) {
    $excel.Quit()
    [Runtime.InteropServices.Marshal]::ReleaseComObject($excel) | Out-Null
  }
  [GC]::Collect()
  [GC]::WaitForPendingFinalizers()
}
