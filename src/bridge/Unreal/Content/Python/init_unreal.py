"""Project-only editor start. Never open a request without a deliberate command."""
import sys
import importlib.util
from pathlib import Path
import unreal
try:
    filename=Path(__file__).resolve().with_name('al2_unreal.py')
    spec=importlib.util.spec_from_file_location('asset_library_2_project',filename)
    plugin=importlib.util.module_from_spec(spec)
    sys.modules[spec.name]=plugin
    spec.loader.exec_module(plugin)
    plugin.register()
except Exception as e:
    unreal.log_warning('Asset Library 2 could not register: '+str(e))
