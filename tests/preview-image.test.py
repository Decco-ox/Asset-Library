"""Run with the bundled Blender Python interpreter; no bpy or third-party packages."""
import pathlib, struct, sys, unittest
sys.path.insert(0,str(pathlib.Path(__file__).resolve().parents[1]/'src'/'worker'))
from preview_image import dimensions, check_budget

def png(w,h):
    return b'\x89PNG\r\n\x1a\n'+b'\x00\x00\x00\x0dIHDR'+struct.pack('>II',w,h)+b'\0'*9

def jpeg(w,h):
    return b'\xff\xd8\xff\xc0\x00\x08\x08'+struct.pack('>HH',h,w)+b'\x01'

class ImageBudget(unittest.TestCase):
    def test_dimensions(self):
        self.assertEqual(dimensions(png(512,256),'image/png'),(512,256))
        self.assertEqual(dimensions(jpeg(256,512),'image/jpeg'),(256,512))
    def test_reject_large_before_decode(self):
        for data,mime in [(png(8192,8192),'image/png'),(jpeg(65535,65535),'image/jpeg')]:
            with self.assertRaises(ValueError):dimensions(data,mime)
    def test_reject_bad_header(self):
        for data,mime in [(b'\x89PNG','image/png'),(b'\xff\xd8\xff\xc0\xff\xff','image/jpeg'),(b'\xff\xd8\xff\xda\x00\x03\x00','image/jpeg'),(b'','image/webp')]:
            with self.assertRaises(ValueError):dimensions(data,mime)
    def test_aggregate(self):
        self.assertEqual(check_budget([(png(256,256),'image/png')]),65536)
        with self.assertRaises(ValueError):check_budget((png(4096,4096),'image/png') for _ in range(9))
if __name__=='__main__':unittest.main()
