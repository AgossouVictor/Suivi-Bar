param(
    [Parameter(Mandatory=$true)][ValidateSet("import","export")][string]$Mode,
    [Parameter(Mandatory=$true)][string]$ExcelPath,
    [Parameter(Mandatory=$true)][string]$JsonPath
)

$ErrorActionPreference = "Stop"

function Parse-OaDate($val, $text) {
    if ($val -is [double] -or $val -is [int]) {
        return ([datetime]::FromOADate([double]$val)).ToString("yyyy-MM-dd")
    }
    if ($val -is [datetime]) {
        return $val.ToString("yyyy-MM-dd")
    }
    if ($text -and ($text -match '^(\d{2})/(\d{2})/(\d{4})$')) {
        return "$($Matches[3])-$($Matches[2])-$($Matches[1])"
    }
    if ($text -and ($text -match '^\d{4}-\d{2}-\d{2}$')) {
        return $text
    }
    return $null
}

function Invoke-ComRetry([scriptblock]$Action) {
    for ($attempt = 1; $attempt -le 8; $attempt++) {
        try {
            return (& $Action)
        } catch {
            $msg = $_.Exception.Message
            if ($attempt -lt 8 -and ($msg -match '0x80010001|0x800AC472|RPC_E_CALL_REJECTED')) {
                Start-Sleep -Milliseconds (200 * $attempt)
            } else {
                throw
            }
        }
    }
}

$excel = New-Object -ComObject Excel.Application
Start-Sleep -Milliseconds 300
Invoke-ComRetry {
    $excel.Visible = $false
    $excel.DisplayAlerts = $false
    $excel.ScreenUpdating = $false
} | Out-Null

try {
    if ($Mode -eq "import") {
        $wb = Invoke-ComRetry { $excel.Workbooks.Open($ExcelPath, 0, $true) }
        $wsP = $wb.Worksheets.Item("Parametres")

        $devise = "$($wsP.Cells.Item(3,2).Value2)".Trim()
        if (-not $devise) { $devise = "FCFA" }
        $seuilVar = if ($null -ne $wsP.Cells.Item(3,6).Value2) { [double]$wsP.Cells.Item(3,6).Value2 } else { 0.20 }

        $products = @()
        for ($r = 7; $r -le 106; $r++) {
            $name = "$($wsP.Cells.Item($r,2).Value2)".Trim()
            if ($name) {
                $st = "$($wsP.Cells.Item($r,11).Value2)".Trim()
                if ($st -ne "Actif" -and $st -ne "Inactif") { $st = "Actif" }
                $code = "$($wsP.Cells.Item($r,1).Value2)".Trim()
                if (-not $code) { $code = "PRD-" + ($r - 6).ToString("000") }
                $products += @{
                    id = $code
                    code = $code
                    name = $name
                    format = "$($wsP.Cells.Item($r,3).Value2)".Trim()
                    bottlesPerCrate = [int]($wsP.Cells.Item($r,4).Value2)
                    refCratePrice = [double]($wsP.Cells.Item($r,5).Value2)
                    salePrice = [double]($wsP.Cells.Item($r,7).Value2)
                    initialStock = [int]($wsP.Cells.Item($r,9).Value2)
                    alertThreshold = [int]($wsP.Cells.Item($r,10).Value2)
                    status = $st
                }
            }
        }

        $waitresses = @()
        for ($r = 7; $r -le 36; $r++) {
            $name = "$($wsP.Cells.Item($r,17).Value2)".Trim()
            if ($name) {
                $st = "$($wsP.Cells.Item($r,18).Value2)".Trim()
                if ($st -ne "Actif" -and $st -ne "Inactif") { $st = "Actif" }
                $waitresses += @{ id = "SRV-" + ($r - 6).ToString("000"); name = $name; status = $st }
            }
        }

        $categories = @()
        for ($r = 7; $r -le 31; $r++) {
            $name = "$($wsP.Cells.Item($r,21).Value2)".Trim()
            if ($name) {
                $st = "$($wsP.Cells.Item($r,22).Value2)".Trim()
                if ($st -ne "Actif" -and $st -ne "Inactif") { $st = "Actif" }
                $categories += @{ name = $name; status = $st }
            }
        }

        $modes = @()
        for ($r = 7; $r -le 16; $r++) {
            $name = "$($wsP.Cells.Item($r,24).Value2)".Trim()
            if ($name) {
                $st = "$($wsP.Cells.Item($r,25).Value2)".Trim()
                if ($st -ne "Actif" -and $st -ne "Inactif") { $st = "Actif" }
                $modes += @{ name = $name; status = $st }
            }
        }

        # Purchases (start at row 32 in rectified .xlsm, or row 10 in older .xlsx)
        $purchases = @()
        $wsA = $wb.Worksheets.Item("Achats")
        $startA = if ("$($wsA.Cells.Item(31,1).Value2)".Trim() -eq "Date achat") { 32 } else { 10 }
        for ($r = $startA; $r -le ($startA + 499); $r++) {
            $prod = "$($wsA.Cells.Item($r,2).Value2)".Trim()
            if ($prod) {
                $dt = Parse-OaDate $wsA.Cells.Item($r,1).Value2 $wsA.Cells.Item($r,1).Text
                if (-not $dt) { $dt = (Get-Date).ToString("yyyy-MM-dd") }
                $cas = [double]($wsA.Cells.Item($r,4).Value2)
                $btl = [double]($wsA.Cells.Item($r,6).Value2)
                $pa  = [double]($wsA.Cells.Item($r,7).Value2)
                $tot = [double]($wsA.Cells.Item($r,8).Value2)
                $frn = "$($wsA.Cells.Item($r,10).Value2)".Trim()
                $purchases += @{
                    id = "ACH-" + ($purchases.Count + 1).ToString("0000")
                    date = $dt; product = $prod; crates = $cas; bottles = $btl
                    cratePrice = $pa; totalAmount = $tot; supplier = $frn
                }
            }
        }

        # Inventories & Sales Periods
        $inventories = @()
        $wsI = $wb.Worksheets.Item("Inventaire")
        if ("$($wsI.Cells.Item(112,1).Value2)".Trim() -eq "Date début") {
            $periodGroups = @{}
            for ($r = 113; $r -le 512; $r++) {
                $prod = "$($wsI.Cells.Item($r,3).Value2)".Trim()
                if ($prod) {
                    $d1 = Parse-OaDate $wsI.Cells.Item($r,1).Value2 $wsI.Cells.Item($r,1).Text
                    $d2 = Parse-OaDate $wsI.Cells.Item($r,2).Value2 $wsI.Cells.Item($r,2).Text
                    $key = "$d1|$d2"
                    if (-not $periodGroups.ContainsKey($key)) {
                        $periodGroups[$key] = @{
                            id = "INV-" + ($periodGroups.Count + 1).ToString("000")
                            dateDebut = $d1; dateFin = $d2
                            validatedAt = (Parse-OaDate $wsI.Cells.Item($r,14).Value2 $wsI.Cells.Item($r,14).Text)
                            items = @()
                        }
                    }
                    $periodGroups[$key].items += @{
                        product = $prod
                        openingStock = [double]$wsI.Cells.Item($r,4).Value2
                        purchasesQty = [double]$wsI.Cells.Item($r,5).Value2
                        availableStock = [double]$wsI.Cells.Item($r,6).Value2
                        physicalStock = [double]$wsI.Cells.Item($r,7).Value2
                        soldQty = [double]$wsI.Cells.Item($r,8).Value2
                        salePrice = [double]$wsI.Cells.Item($r,9).Value2
                        revenue = [double]$wsI.Cells.Item($r,10).Value2
                        cmp = [double]$wsI.Cells.Item($r,11).Value2
                        cogs = [double]$wsI.Cells.Item($r,12).Value2
                        margin = [double]$wsI.Cells.Item($r,13).Value2
                    }
                }
            }
            $inventories = @($periodGroups.Values)
        }

        $salesPeriods = @()
        $wsV = $wb.Worksheets.Item("Ventes")
        if ("$($wsV.Cells.Item(113,1).Value2)".Trim() -eq "ID Période") {
            for ($r = 114; $r -le 213; $r++) {
                $perId = "$($wsV.Cells.Item($r,1).Value2)".Trim()
                if ($perId) {
                    $d1 = Parse-OaDate $wsV.Cells.Item($r,2).Value2 $wsV.Cells.Item($r,2).Text
                    $d2 = Parse-OaDate $wsV.Cells.Item($r,3).Value2 $wsV.Cells.Item($r,3).Text
                    $pItems = @()
                    for ($k = 217; $k -le 1216; $k++) {
                        if ("$($wsV.Cells.Item($k,1).Value2)".Trim() -eq $perId) {
                            $pItems += @{
                                product = "$($wsV.Cells.Item($k,4).Value2)".Trim()
                                format = "$($wsV.Cells.Item($k,5).Value2)".Trim()
                                soldQty = [double]$wsV.Cells.Item($k,6).Value2
                                salePrice = [double]$wsV.Cells.Item($k,7).Value2
                                revenue = [double]$wsV.Cells.Item($k,8).Value2
                                cogs = [double]$wsV.Cells.Item($k,9).Value2
                                margin = [double]$wsV.Cells.Item($k,10).Value2
                            }
                        }
                    }
                    $salesPeriods += @{
                        id = $perId; dateDebut = $d1; dateFin = $d2
                        savedAt = (Parse-OaDate $wsV.Cells.Item($r,11).Value2 $wsV.Cells.Item($r,11).Text)
                        totalQty = [double]$wsV.Cells.Item($r,6).Value2
                        totalRevenue = [double]$wsV.Cells.Item($r,7).Value2
                        totalCogs = [double]$wsV.Cells.Item($r,8).Value2
                        totalMargin = [double]$wsV.Cells.Item($r,9).Value2
                        items = $pItems
                    }
                }
            }
        }

        $waitressSales = @()
        try {
            $wsS = $wb.Worksheets.Item("Suivi_Serveuses")
            for ($r = 21; $r -le 520; $r++) {
                $srv = "$($wsS.Cells.Item($r,2).Value2)".Trim()
                if ($srv) {
                    $dt = Parse-OaDate $wsS.Cells.Item($r,1).Value2 $wsS.Cells.Item($r,1).Text
                    $waitressSales += @{
                        id = "SRV-V-" + ($waitressSales.Count + 1).ToString("0000")
                        date = $dt; waitress = $srv
                        amount = [double]$wsS.Cells.Item($r,3).Value2
                        note = "$($wsS.Cells.Item($r,4).Value2)".Trim()
                    }
                }
            }
        } catch {}

        $expenses = @()
        $wsD = $wb.Worksheets.Item("Depenses")
        for ($r = 10; $r -le 509; $r++) {
            $des = "$($wsD.Cells.Item($r,2).Value2)".Trim()
            if ($des) {
                $dt = Parse-OaDate $wsD.Cells.Item($r,1).Value2 $wsD.Cells.Item($r,1).Text
                $expenses += @{
                    id = "DEP-" + ($expenses.Count + 1).ToString("0000")
                    date = $dt; label = $des
                    category = "$($wsD.Cells.Item($r,3).Value2)".Trim()
                    amount = [double]$wsD.Cells.Item($r,4).Value2
                    paymentMode = "$($wsD.Cells.Item($r,5).Value2)".Trim()
                    note = "$($wsD.Cells.Item($r,6).Value2)".Trim()
                }
            }
        }

        $result = @{
            settings = @{ currency = $devise; priceAlertThreshold = $seuilVar; barName = "Mon Bar" }
            products = $products
            waitresses = $waitresses
            categories = $categories
            paymentModes = $modes
            purchases = $purchases
            inventories = $inventories
            salesPeriods = $salesPeriods
            waitressSales = $waitressSales
            expenses = $expenses
        }
        $json = $result | ConvertTo-Json -Depth 10
        [System.IO.File]::WriteAllText($JsonPath, $json, [System.Text.UTF8Encoding]::new($false))
        $wb.Close($false)
        Write-Output "IMPORT_OK"
    }
    elseif ($Mode -eq "export") {
        $data = Get-Content $JsonPath -Raw -Encoding UTF8 | ConvertFrom-Json
        $wb = Invoke-ComRetry { $excel.Workbooks.Add() }
        while ($wb.Worksheets.Count -lt 7) { Invoke-ComRetry { $wb.Worksheets.Add([Type]::Missing, $wb.Worksheets.Item($wb.Worksheets.Count)) | Out-Null } }

        $names = @("Parametres","Achats","Inventaires","Ventes_Periodes","Suivi_Serveuses","Depenses","Synthese")
        for ($i = 0; $i -lt 7; $i++) { $wb.Worksheets.Item($i+1).Name = $names[$i] }

        function Write-SheetTable($ws, [string]$title, [string[]]$headers, [object[]]$rows) {
            $ws.Cells.Item(1,1) = $title
            $ws.Cells.Item(1,1).Font.Bold = $true; $ws.Cells.Item(1,1).Font.Size = 13
            for ($c = 0; $c -lt $headers.Length; $c++) {
                $cell = $ws.Cells.Item(3, $c+1)
                $cell.Value2 = $headers[$c]
                $cell.Font.Bold = $true
                $cell.Interior.Color = 0x4A2A1B
                $cell.Font.Color = 0xFFFFFF
            }
            $rIdx = 4
            foreach ($row in $rows) {
                for ($c = 0; $c -lt $row.Length; $c++) {
                    $ws.Cells.Item($rIdx, $c+1) = $row[$c]
                }
                $rIdx++
            }
            $ws.Columns.AutoFit() | Out-Null
        }

        $pRows = @()
        foreach ($p in $data.products) {
            $pRows += ,@($p.code, $p.name, $p.format, $p.bottlesPerCrate, $p.refCratePrice, $p.salePrice, $p.initialStock, $p.alertThreshold, $p.status)
        }
        Write-SheetTable $wb.Worksheets.Item("Parametres") "BASE DES PRODUITS" @("Code","Désignation","Format","Btlles/Casier","Prix Achat Casier","Prix Vente","Stock Initial","Seuil Alerte","Statut") $pRows

        $aRows = @()
        foreach ($a in $data.purchases) {
            $aRows += ,@($a.date, $a.product, $a.crates, $a.bottles, $a.cratePrice, $a.totalAmount, $a.supplier)
        }
        Write-SheetTable $wb.Worksheets.Item("Achats") "HISTORIQUE DES ACHATS" @("Date","Produit","Casiers","Bouteilles","Prix Casier","Montant Total","Fournisseur") $aRows

        $iRows = @()
        foreach ($inv in $data.inventories) {
            foreach ($it in $inv.items) {
                $iRows += ,@($inv.id, $inv.dateDebut, $inv.dateFin, $it.product, $it.openingStock, $it.purchasesQty, $it.availableStock, $it.physicalStock, $it.soldQty, $it.revenue, $it.cmp, $it.cogs, $it.margin)
            }
        }
        Write-SheetTable $wb.Worksheets.Item("Inventaires") "HISTORIQUE DES INVENTAIRES VALIDÉS" @("ID","Début","Fin","Produit","Stock Début","Achats","Dispo","Physique","Vendu","CA","CMP","Coût CMP","Marge") $iRows

        $vRows = @()
        foreach ($vp in $data.salesPeriods) {
            $vRows += ,@($vp.id, $vp.dateDebut, $vp.dateFin, $vp.totalQty, $vp.totalRevenue, $vp.totalCogs, $vp.totalMargin, $vp.savedAt)
        }
        Write-SheetTable $wb.Worksheets.Item("Ventes_Periodes") "PÉRIODES DE VENTES ENREGISTRÉES (INVENTAIRES)" @("ID Période","Début","Fin","Qté Vendue","CA Global","Coût CMP","Marge Brute","Date Enreg.") $vRows

        $sRows = @()
        foreach ($sv in $data.waitressSales) {
            $sRows += ,@($sv.date, $sv.waitress, $sv.amount, $sv.note)
        }
        Write-SheetTable $wb.Worksheets.Item("Suivi_Serveuses") "SUIVI INDÉPENDANT DES SERVEUSES" @("Date","Serveuse","CA Journalier","Observation") $sRows

        $dRows = @()
        foreach ($dp in $data.expenses) {
            $dRows += ,@($dp.date, $dp.label, $dp.category, $dp.amount, $dp.paymentMode, $dp.note)
        }
        Write-SheetTable $wb.Worksheets.Item("Depenses") "REGISTRE DES DÉPENSES" @("Date","Désignation","Catégorie","Montant","Mode","Observation") $dRows

        $totCA = ($data.salesPeriods | Measure-Object -Property totalRevenue -Sum).Sum
        $totCogs = ($data.salesPeriods | Measure-Object -Property totalCogs -Sum).Sum
        $totAch = ($data.purchases | Measure-Object -Property totalAmount -Sum).Sum
        $totDep = ($data.expenses | Measure-Object -Property amount -Sum).Sum
        $totSrv = ($data.waitressSales | Measure-Object -Property amount -Sum).Sum
        $synRows = @(
            ,@("CA Global (Inventaires)", [double]$totCA),
            ,@("Coût des Ventes (CMP)", [double]$totCogs),
            ,@("Marge Brute (Inventaires)", [double]($totCA - $totCogs)),
            ,@("Total Dépenses", [double]$totDep),
            ,@("Résultat Net après Dépenses", [double]($totCA - $totCogs - $totDep)),
            ,@("Total Achats (Flux)", [double]$totAch),
            ,@("Cumul Indépendant Serveuses", [double]$totSrv)
        )
        Write-SheetTable $wb.Worksheets.Item("Synthese") "SYNTHÈSE FINANCIÈRE GLOBALE" @("Indicateur","Montant") $synRows

        Invoke-ComRetry { $wb.SaveAs($ExcelPath, 51) } | Out-Null
        Invoke-ComRetry { $wb.Close($false) } | Out-Null
        Start-Sleep -Milliseconds 150
        Write-Output "EXPORT_OK"
    }
}
finally {
    try { $excel.Quit() } catch {}
    try { [System.Runtime.Interopservices.Marshal]::ReleaseComObject($excel) | Out-Null } catch {}
}
