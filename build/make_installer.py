"""Builds Atlas-Setup.exe from dist/win-unpacked with NSIS (no Wine needed).
Usage: python3 build/make_installer.py <folder holding WinShell.dll>"""
import json, pathlib, subprocess, sys

root = pathlib.Path(__file__).resolve().parent.parent
app = root / 'dist' / 'win-unpacked'
version = json.loads((root / 'package.json').read_text())['version']
plugins = pathlib.Path(sys.argv[1]).resolve()
win = lambda p: str(p.relative_to(app)).replace('/', '\\').replace('$', '$$')

# The uninstaller removes exactly what was installed, so it can never wipe a
# folder that also holds your own files.
files = sorted(p for p in app.rglob('*') if p.is_file())
folders = sorted((p for p in app.rglob('*') if p.is_dir()), key=lambda p: -len(p.parts))
remove = [f'Delete "$INSTDIR\\{win(p)}"' for p in files] + [f'RMDir "$INSTDIR\\{win(p)}"' for p in folders]
(root / 'dist' / 'uninstall-files.nsh').write_text('\n'.join(remove) + '\n', encoding='utf-8')

nsi = r'''
Unicode true
!include "MUI2.nsh"
!addplugindir "@PLUGINS@"
Name "Atlas"
OutFile "@OUT@"
InstallDir "$LOCALAPPDATA\Programs\Atlas"
InstallDirRegKey HKCU "Software\UZU_BUILDZ\Atlas" "InstallDir"
RequestExecutionLevel user
SetCompressor /SOLID lzma
!define MUI_ICON "@ICON@"
!define MUI_UNICON "@ICON@"
!define UNKEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\UZU_BUILDZ_Atlas"
!define MUI_WELCOMEPAGE_TEXT "This installs Atlas for your Windows account. Close Atlas first if it is open. On first start, a setup window asks for your AI provider key and preferences."
!define MUI_FINISHPAGE_RUN "$INSTDIR\Atlas.exe"
!define MUI_FINISHPAGE_RUN_TEXT "Start Atlas and set it up"
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"
BrandingText "UZU_BUILDZ"

Section
  ; Program files from an earlier version are replaced. Your data is elsewhere.
  RMDir /r "$INSTDIR\resources\app"
  SetOutPath "$INSTDIR"
  File /r "@APP@/*"
  File /oname=atlas.ico "@ICON@"
  WriteUninstaller "$INSTDIR\Uninstall Atlas.exe"
  CreateShortcut "$SMPROGRAMS\Atlas.lnk" "$INSTDIR\Atlas.exe" "" "$INSTDIR\atlas.ico"
  CreateShortcut "$DESKTOP\Atlas.lnk" "$INSTDIR\Atlas.exe" "" "$INSTDIR\atlas.ico"
  ; Windows only shows notifications for a shortcut that carries the app's id.
  WinShell::SetLnkAUMI "$SMPROGRAMS\Atlas.lnk" "com.uzubuildz.atlas"
  WinShell::SetLnkAUMI "$DESKTOP\Atlas.lnk" "com.uzubuildz.atlas"
  WriteRegStr HKCU "Software\UZU_BUILDZ\Atlas" "InstallDir" "$INSTDIR"
  WriteRegStr HKCU "${UNKEY}" "DisplayName" "Atlas"
  WriteRegStr HKCU "${UNKEY}" "DisplayVersion" "@VERSION@"
  WriteRegStr HKCU "${UNKEY}" "Publisher" "UZU_BUILDZ"
  WriteRegStr HKCU "${UNKEY}" "DisplayIcon" "$INSTDIR\atlas.ico"
  WriteRegStr HKCU "${UNKEY}" "UninstallString" '"$INSTDIR\Uninstall Atlas.exe"'
  WriteRegDWORD HKCU "${UNKEY}" "NoModify" 1
  WriteRegDWORD HKCU "${UNKEY}" "NoRepair" 1
SectionEnd

Section "Uninstall"
  !include "@LIST@"
  Delete "$INSTDIR\atlas.ico"
  Delete "$INSTDIR\Uninstall Atlas.exe"
  RMDir "$INSTDIR"
  Delete "$SMPROGRAMS\Atlas.lnk"
  Delete "$DESKTOP\Atlas.lnk"
  DeleteRegKey HKCU "${UNKEY}"
  DeleteRegKey HKCU "Software\UZU_BUILDZ\Atlas"
  ; Chats, memory, keys and your workspace are kept.
SectionEnd
'''
out = root / 'dist' / f'Atlas-Setup-{version}.exe'
for key, value in {'PLUGINS': plugins, 'OUT': out, 'APP': app, 'VERSION': version,
                   'ICON': root / 'build' / 'icon.ico', 'LIST': root / 'dist' / 'uninstall-files.nsh'}.items():
    nsi = nsi.replace(f'@{key}@', str(value))
script = root / 'dist' / 'installer.nsi'
script.write_text(nsi, encoding='utf-8-sig')
subprocess.run(['makensis', '-V2', str(script)], check=True)
